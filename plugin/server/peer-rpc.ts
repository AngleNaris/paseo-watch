/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolvePaseoHome } from "./paseo-home";
import { join } from "node:path";
import { timeoutError } from "../shared/network";

const HOST_ROUTE_OPCODE = 0x30;
const MAX_HOST_ROUTE_ID_BYTES = 256;
const PLUGIN_OUTPUT_OPCODE = 0x21;
const CONNECT_TIMEOUT_MS = 10_000;
const PEER_RPC_TIMEOUT_MS = 10_000;
const PEER_CAPABILITIES = {
  hello_rejection: true,
  plugin_binary_payloads: true,
} as const;

interface SocketMessageEvent {
  data: unknown;
}
interface SocketCloseEvent {
  code?: number;
  reason?: string;
}
interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: SocketMessageEvent) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: "close", listener: (event: SocketCloseEvent) => void): void;
}
type SocketCtor = new (url: string) => SocketLike;

export interface PeerMediaChannel {
  invoke(method: string, input: unknown): Promise<unknown>;
  close(): Promise<void>;
}

/** Only this adapter authenticates to the daemon. No credential is returned to tools or HTTP. */
export function localMediaEndpoint(listen: unknown): string {
  const ipv4 = String(listen).match(/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0):([0-9]+)$/);
  const ipv6 = String(listen).match(/^\[(?:::|::1)\]:([0-9]+)$/);
  const port = Number(ipv4?.[1] ?? ipv6?.[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("没有可用的本机 Paseo 认证端点");
  return `ws://${ipv6 ? "[::1]" : "127.0.0.1"}:${port}/ws`;
}

export function decodeHostRouteFrame(bytes: Uint8Array): { routeId: string; payload: Uint8Array } | null {
  if (bytes.byteLength < 3 || bytes[0] !== HOST_ROUTE_OPCODE) return null;
  const idLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(1);
  if (!idLength || idLength > MAX_HOST_ROUTE_ID_BYTES || bytes.byteLength < 3 + idLength) return null;
  try {
    const routeId = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(3, 3 + idLength));
    return { routeId, payload: bytes.subarray(3 + idLength) };
  } catch {
    return null;
  }
}

export function decodePluginOutputFrame(bytes: Uint8Array): { requestId: string; payload: Uint8Array } | null {
  if (bytes.byteLength < 2 || bytes[0] !== PLUGIN_OUTPUT_OPCODE) return null;
  const idLength = bytes[1];
  if (!idLength || idLength > bytes.byteLength - 2) return null;
  try {
    const requestId = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(2, 2 + idLength));
    // Copy into an owned Uint8Array so consumers do not hold the entire WS receive buffer.
    return { requestId, payload: new Uint8Array(bytes.subarray(2 + idLength)) };
  } catch {
    return null;
  }
}

async function toBinaryBytes(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data && typeof data === "object" && "arrayBuffer" in data && typeof (data as { arrayBuffer: unknown }).arrayBuffer === "function") {
    return new Uint8Array(await (data as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer());
  }
  return null;
}

function makeRpcError(payload: Record<string, unknown>, fallback: string): Error {
  const message = typeof payload.error === "string" && payload.error ? payload.error : fallback;
  const err = new Error(message) as Error & { code?: string };
  if (typeof payload.code === "string" && payload.code) err.code = payload.code;
  return err;
}

function rejectionReason(reason: unknown): string {
  if (reason === "password_required") return "Password required";
  if (reason === "incorrect_password") return "Incorrect password";
  if (reason === "incompatible_protocol") return "Incompatible protocol version";
  return typeof reason === "string" && reason ? reason : "Connection rejected";
}

interface PendingWaiter {
  responseType: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Connects directly to the local Paseo daemon WebSocket using Node's built-in
 * WebSocket API and opens a host-routed session to invoke `paseo-watch` media
 * RPCs on a peer daemon without importing `@getpaseo/client`.
 */
export type OpenPeerMedia = (serverId: string) => Promise<PeerMediaChannel>;

export class PeerMediaUnavailableError extends Error {
  constructor(reason: string) {
    super("跨主机媒体不可用：" + reason + "。本机文件预览和其他观星台功能不受影响。");
    this.name = "PeerMediaUnavailableError";
  }
}

export async function openPeerMedia(
  serverId: string,
  options?: { home?: string; connectTimeoutMs?: number; WebSocketImpl?: SocketCtor },
): Promise<PeerMediaChannel> {
  const SocketImpl = options?.WebSocketImpl ?? (globalThis as unknown as { WebSocket?: SocketCtor }).WebSocket;
  if (typeof SocketImpl !== "function") {
    throw new PeerMediaUnavailableError("当前运行时缺少内置 WebSocket");
  }
  const home = resolvePaseoHome(options?.home);
  const timeoutMs = options?.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  let endpoint: string;
  let expectedServerId: string;
  let token: string;
  try {
    const descriptor = JSON.parse(await readFile(join(home, "paseo.pid"), "utf8")) as { listen?: unknown; serverId?: unknown };
    expectedServerId = typeof descriptor.serverId === "string" ? descriptor.serverId : "";
    endpoint = localMediaEndpoint(descriptor.listen);
    token = (await readFile(join(home, "local-credential"), "utf8")).trim();
    if (!token) throw new Error("Empty local credential");
  } catch {
    throw new PeerMediaUnavailableError("找不到受支持的本机 Paseo 回环端点或认证配置");
  }

  const ws = new SocketImpl(endpoint);
  ws.binaryType = "arraybuffer";

  let closed = false;
  let routeId: string | null = null;
  let routeScopeId: string | null = null;
  const originWaiters = new Map<string, PendingWaiter>();
  const peerWaiters = new Map<string, PendingWaiter>();

  let originReadyResolve: (() => void) | null = null;
  let originReadyReject: ((err: Error) => void) | null = null;
  let peerReadyResolve: (() => void) | null = null;
  let peerReadyReject: ((err: Error) => void) | null = null;

  const failAll = (err: Error) => {
    if (originReadyReject) {
      const reject = originReadyReject;
      originReadyResolve = null;
      originReadyReject = null;
      reject(err);
    }
    if (peerReadyReject) {
      const reject = peerReadyReject;
      peerReadyResolve = null;
      peerReadyReject = null;
      reject(err);
    }
    for (const [id, waiter] of originWaiters) {
      originWaiters.delete(id);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    for (const [id, waiter] of peerWaiters) {
      peerWaiters.delete(id);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      if (ws.readyState === 1) {
        if (routeId) {
          ws.send(JSON.stringify({ type: "session", message: { type: "hosts.route.close.request", routeId } }));
        } else if (routeScopeId) {
          ws.send(JSON.stringify({ type: "session", message: { type: "hosts.route.close.request", scopeId: routeScopeId } }));
        }
      }
    } catch {
      /* ignore close notification errors */
    }
    failAll(new Error("媒体通道已关闭"));
    try {
      ws.close(1000, "Client closed");
    } catch {
      /* ignore socket close errors */
    }
  };

  const sendOriginJson = (payload: unknown) => {
    if (closed || ws.readyState !== 1) throw new Error("本机 Paseo 连接已断开");
    ws.send(JSON.stringify(payload));
  };

  const waitForOrigin = <T>(requestId: string, responseType: string, message: Record<string, unknown>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        originWaiters.delete(requestId);
        reject(new Error("本机 Paseo 请求超时"));
      }, timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      originWaiters.set(requestId, {
        responseType,
        resolve: value => resolve(value as T),
        reject,
        timer,
      });
      try {
        sendOriginJson({ type: "session", message: { ...message, requestId } });
      } catch (err) {
        originWaiters.delete(requestId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

  const handlePeerText = (raw: string) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed.type === "hello.rejected") {
      const err = new Error(rejectionReason(parsed.reason));
      if (peerReadyReject) {
        const reject = peerReadyReject;
        peerReadyResolve = null;
        peerReadyReject = null;
        reject(err);
      }
      return;
    }
    if (parsed.type !== "session" || !parsed.message || typeof parsed.message !== "object") return;
    const msg = parsed.message as { type?: unknown; payload?: Record<string, unknown> };
    const payload = msg.payload && typeof msg.payload === "object" ? msg.payload : undefined;
    if (msg.type === "status" && payload?.status === "server_info") {
      if (peerReadyResolve) {
        const resolve = peerReadyResolve;
        peerReadyResolve = null;
        peerReadyReject = null;
        resolve();
      }
      return;
    }
    const reqId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (!reqId) return;
    const waiter = peerWaiters.get(reqId);
    if (!waiter) return;
    if (msg.type === "rpc_error") {
      peerWaiters.delete(reqId);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(makeRpcError(payload ?? {}, "远端媒体 RPC 失败"));
      return;
    }
    if (msg.type === waiter.responseType) {
      peerWaiters.delete(reqId);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(payload?.output);
    }
  };

  const handleOriginBinary = (bytes: Uint8Array) => {
    const routed = decodeHostRouteFrame(bytes);
    if (!routed || !routeId || routed.routeId !== routeId) return;
    const pluginFrame = decodePluginOutputFrame(routed.payload);
    if (!pluginFrame) return;
    const waiter = peerWaiters.get(pluginFrame.requestId);
    if (!waiter) return;
    peerWaiters.delete(pluginFrame.requestId);
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.resolve(pluginFrame.payload);
  };

  const handleOriginText = (raw: string) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed.type === "hello.rejected") {
      const err = new Error(rejectionReason(parsed.reason));
      failAll(err);
      void close();
      return;
    }
    if (parsed.type !== "session" || !parsed.message || typeof parsed.message !== "object") return;
    const msg = parsed.message as { type?: unknown; payload?: Record<string, unknown> };
    const payload = msg.payload && typeof msg.payload === "object" ? msg.payload : undefined;
    if (msg.type === "status" && payload?.status === "server_info") {
      if (originReadyResolve) {
        const resolve = originReadyResolve;
        originReadyResolve = null;
        originReadyReject = null;
        resolve();
      }
      return;
    }
    if (msg.type === "hosts.route.frame" && routeId && payload?.subscriptionId === routeId && typeof payload.data === "string") {
      handlePeerText(payload.data);
      return;
    }
    if (msg.type === "hosts.route.closed" && routeId && payload?.subscriptionId === routeId) {
      const err = new Error(typeof payload.message === "string" && payload.message ? payload.message : "目标主机路由已关闭") as Error & { code?: string };
      if (typeof payload.code === "string" && payload.code) err.code = payload.code;
      failAll(err);
      void close();
      return;
    }
    const reqId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (!reqId) return;
    const waiter = originWaiters.get(reqId);
    if (!waiter) return;
    if (msg.type === "rpc_error") {
      originWaiters.delete(reqId);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(makeRpcError(payload ?? {}, "本机 Paseo RPC 失败"));
      return;
    }
    if (msg.type === waiter.responseType) {
      originWaiters.delete(reqId);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(payload);
    }
  };

  ws.addEventListener("message", event => {
    if (typeof event.data === "string") {
      handleOriginText(event.data);
      return;
    }
    void toBinaryBytes(event.data).then(bytes => {
      if (bytes) handleOriginBinary(bytes);
    }).catch(() => {});
  });
  ws.addEventListener("error", () => {
    failAll(new Error("本机 Paseo WebSocket 连接失败"));
    void close();
  });
  ws.addEventListener("close", event => {
    closed = true;
    const detail = event.reason ? ` (${event.reason})` : "";
    failAll(new Error(`本机 Paseo 连接已关闭${detail}`));
  });

  try {
    // 1. Connect and authenticate to the local daemon.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接本机 Paseo 超时")), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      originReadyResolve = () => { clearTimeout(timer); resolve(); };
      originReadyReject = err => { clearTimeout(timer); reject(err); };
      ws.addEventListener("open", () => {
        try {
          sendOriginJson({
            type: "hello",
            clientId: `watch-media-${randomUUID()}`,
            clientType: "cli",
            protocolVersion: 1,
            auth: { kind: "localCredential", token },
            capabilities: PEER_CAPABILITIES,
          });
        } catch (err) {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });

    // 2. Verify local daemon identity and confirm target peer is enabled and online.
    const listPayload = await waitForOrigin<{
      directory?: { self?: { serverId?: string }; hosts?: Array<{ serverId?: string; enabled?: boolean; status?: string }> };
    }>(randomUUID(), "hosts.list.response", { type: "hosts.list.request" });
    const dir = listPayload?.directory;
    if (!expectedServerId || expectedServerId !== dir?.self?.serverId) throw Error("本机 daemon 身份与运行描述不匹配");
    if (!dir?.hosts?.some(h => h.serverId === serverId && h.enabled && h.status === "online")) {
      throw Error("目标主机未连接或已停用");
    }

    // 3. Open routed channel to the peer host.
    routeScopeId = randomUUID();
    const routePayload = await waitForOrigin<{ routeId?: string }>(
      randomUUID(),
      "hosts.route.open.response",
      { type: "hosts.route.open.request", serverId, scopeId: routeScopeId },
    );
    if (!routePayload?.routeId) throw Error("无法建立目标主机媒体通道");
    routeId = routePayload.routeId;

    // 4. Perform Paseo hello handshake inside the routed host channel.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接远端主机媒体通道超时")), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      peerReadyResolve = () => { clearTimeout(timer); resolve(); };
      peerReadyReject = err => { clearTimeout(timer); reject(err); };
      try {
        const peerHello = JSON.stringify({
          type: "hello",
          clientId: `watch-media-peer-${randomUUID()}`,
          clientType: "cli",
          protocolVersion: 1,
          capabilities: PEER_CAPABILITIES,
        });
        sendOriginJson({
          type: "session",
          message: { type: "hosts.route.frame.request", routeId, data: peerHello, binary: false },
        });
      } catch (err) {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return {
      invoke(method: string, input: unknown) {
        return new Promise<unknown>((resolve, reject) => {
          if (closed || !routeId || ws.readyState !== 1) {
            reject(new Error("目标主机媒体通道已断开"));
            return;
          }
          const requestId = randomUUID();
          const timer = setTimeout(() => {
            peerWaiters.delete(requestId);
            reject(timeoutError("远端媒体请求超时"));
            void close();
          }, PEER_RPC_TIMEOUT_MS);
          (timer as unknown as { unref?: () => void }).unref?.();
          peerWaiters.set(requestId, {
            responseType: "plugin.rpc.invoke.response",
            resolve,
            reject,
            timer,
          });
          try {
            const inner = JSON.stringify({
              type: "session",
              message: {
                type: "plugin.rpc.invoke.request",
                requestId,
                pluginId: "paseo-watch",
                method,
                input,
              },
            });
            sendOriginJson({
              type: "session",
              message: { type: "hosts.route.frame.request", routeId, data: inner, binary: false },
            });
          } catch (err) {
            peerWaiters.delete(requestId);
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}
