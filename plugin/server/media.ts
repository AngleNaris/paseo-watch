/// <reference types="node" />
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, open, realpath, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PaseoApi } from "@getpaseo/client";
import { createHostClient, createHostChannelTransport } from "@getpaseo/client/node";
import type { z } from "zod";
import { inspectMediaRpc, readMediaChunkRpc, mediaInfo, mediaTarget, parseMediaReferences, type MediaKind } from "../shared/media";
import type { WatchSettings } from "../shared/contracts";
import type { Store } from "./store";
import type { RemoteHostWatcher } from "./remote-hosts";
import { guardedRead, NetworkBudget } from "./network";
import { backoff, deadline, pause } from "../shared/network";

type Info = z.infer<typeof mediaInfo>;
type Target = z.infer<typeof mediaTarget>;
type Entry = Info & { created: number; source: Target };
const MiB = 1024 * 1024;
export const CHUNK_BYTES = 512 * 1024;
export const MEDIA_LIMIT = 128 * MiB;
export const CACHE_LIMIT = 512 * MiB;
export const CACHE_TTL = 24 * 60 * 60 * 1000;
const types: Record<string, [MediaKind, string]> = {
  png: ["image", "image/png"], jpg: ["image", "image/jpeg"], jpeg: ["image", "image/jpeg"],
  webp: ["image", "image/webp"], gif: ["image", "image/gif"], bmp: ["image", "image/bmp"], avif: ["image", "image/avif"],
  mp4: ["video", "video/mp4"], webm: ["video", "video/webm"], mov: ["video", "video/quicktime"], m4v: ["video", "video/mp4"],
  mp3: ["audio", "audio/mpeg"], wav: ["audio", "audio/wav"], ogg: ["audio", "audio/ogg"], m4a: ["audio", "audio/mp4"], flac: ["audio", "audio/flac"],
  pdf: ["pdf", "application/pdf"], txt: ["text", "text/plain; charset=utf-8"], md: ["text", "text/plain; charset=utf-8"],
  json: ["text", "text/plain; charset=utf-8"], csv: ["text", "text/plain; charset=utf-8"], tsv: ["text", "text/plain; charset=utf-8"],
  log: ["text", "text/plain; charset=utf-8"], yaml: ["text", "text/plain; charset=utf-8"], yml: ["text", "text/plain; charset=utf-8"], xml: ["text", "text/plain; charset=utf-8"],
  zip: ["file", "application/octet-stream"], docx: ["file", "application/octet-stream"], xlsx: ["file", "application/octet-stream"],
};
export function normalizeMediaPath(raw: string): string {
  const p = /^file:/i.test(raw.trim()) ? fileURLToPath(raw.trim()) : raw.trim();
  if (!isAbsolute(p) || p.includes("\0") || p.startsWith("\\\\") || p.startsWith("//") || /:(?![\\/])/.test(p.slice(2))) throw Error("媒体路径必须是本机绝对路径，禁止网络路径或备用数据流");
  return resolve(p);
}
export function assertPublicPath(raw: string) {
  const parts = raw.replace(/\\/g, "/").toLowerCase().split("/").map(p => p.replace(/[ .]+$/, ""));
  if (parts.some(p => /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git|\.codex|\.agents|\.claude|\.gemini|\.opencode|\.config|\.mozilla|chrome|chromium|edge|brave-browser|credentials?|secrets?|tokens?|private|keychains?|login data|cookies|local storage|session storage|local state|secure preferences|preferences|known_hosts|authorized_keys)$/.test(p) ||
    /^(?:\.npmrc|\.pypirc|\.?_?netrc|\.git-credentials|\.bash_history|\.zsh_history|consolehost_history)(?:\.|$)/.test(p) ||
    /^\.env(?:\.|$)/.test(p) || /(?:^|[._-])(?:secrets?|tokens?|credentials?|passwords?|passwd|private[-_]?key|api[-_]?key)(?:[._-]|$)/.test(p) ||
    /\.(?:pem|key|p12|pfx|kdbx|keystore)$/.test(p) || /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$)/.test(p))) throw Error("禁止读取凭据、密钥或私密目录");
  if (parts.includes(".paseo")) throw Error("禁止读取 Paseo 私有数据");
}
export function within(file: string, root: string) {
  const rel = relative(root, file);
  return !!rel && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../") && !isAbsolute(rel);
}
function version(s: { size: number; mtimeMs: number; ino: number }) { return `${s.size}:${s.mtimeMs}:${s.ino}`; }
function spec(path: string) {
  const t = types[extname(path).slice(1).toLowerCase()];
  if (!t) throw Error("不支持该文件类型；可预览图片、音视频、PDF、文本或下载 zip/docx/xlsx");
  return t;
}

/** Only this adapter authenticates to the daemon. No credential is returned to tools or HTTP. */
export function localMediaEndpoint(listen: unknown): string {
  const ipv4 = String(listen).match(/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0):([0-9]+)$/);
  const ipv6 = String(listen).match(/^\[(?:::|::1)\]:([0-9]+)$/);
  const port = Number(ipv4?.[1] ?? ipv6?.[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("没有可用的本机 Paseo 认证端点");
  return `ws://${ipv6 ? "[::1]" : "127.0.0.1"}:${port}/ws`;
}
export async function openPeerMedia(serverId: string) {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const descriptor = JSON.parse(await readFile(join(home, "paseo.pid"), "utf8"));
  const origin = createHostClient(localMediaEndpoint(descriptor.listen), { clientId: `watch-media-${randomUUID()}`, clientType: "cli",
    reconnect: { enabled: false }, connectTimeoutMs: 10_000,
    localCredential: async () => (await readFile(join(home, "local-credential"), "utf8")).trim() });
  let peer: ReturnType<typeof createHostClient> | undefined;
  try {
    await origin.connect();
    const dir = await origin.listHosts();
    if (descriptor.serverId !== dir.self.serverId) throw Error("本机 daemon 身份与运行描述不匹配");
    if (!dir.hosts.some(h => h.serverId === serverId && h.enabled && h.status === "online")) throw Error("目标主机未连接或已停用");
    peer = createHostClient("ws://host-route/ws", { clientId: `watch-media-peer-${randomUUID()}`, clientType: "cli",
      reconnect: { enabled: false }, connectTimeoutMs: 10_000,
      transportFactory: createHostChannelTransport(origin, serverId, randomUUID(), null) });
    await peer.connect();
    return { invoke: (method: string, input: unknown) => peer!.invokePluginRpc("paseo-watch", method, input),
      close: async () => { try { await peer?.close(); } finally { await origin.close(); } } };
  } catch (err) { try { await peer?.close(); } finally { await origin.close(); } throw err; }
}

export class WatchMedia {
  private entries = new Map<string, Entry>();
  private initialized: Promise<void> | undefined;
  private serial: Promise<unknown> = Promise.resolve();
  private http: Server | undefined;
  private token = randomBytes(32).toString("hex");
  private timer: ReturnType<typeof setInterval>;
  private stopped = false;
  private lifetime = new AbortController();
  private budget = new NetworkBudget(2, 16, 5000);
  private jobs = new Map<string, { controller: AbortController; consumers: Set<string>; promise: Promise<Info & { localUrl: string; block: string }> }>();
  private consumers = new Map<string, AbortController>();
  private cancelled = new Map<string, number>();
  private partials = new Set<string>();
  private reserved = 0;
  constructor(private store: Store, private settings: () => WatchSettings, private remote: RemoteHostWatcher,
    readonly directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "paseo-watch-bot", "media-cache"),
    private peer = openPeerMedia, private limits = { capacity: CACHE_LIMIT, ttl: CACHE_TTL },
    private network = { chunkMs: 10_000, transferMs: 120_000, retryBaseMs: 250 }) {
    this.timer = setInterval(() => { void this.exclusive(async () => { await this.init(); await this.prune(); }).catch(() => {}); }, 60_000);
    // Shared RN timer types are numeric; this module always runs in the Node server.
    (this.timer as unknown as { unref(): void }).unref();
  }
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const job = this.serial.then(() => { if (this.stopped) throw Error("媒体服务已关闭"); return fn(); });
    this.serial = job.catch(() => {}); return job;
  }
  private init() {
    if (this.initialized) return this.initialized;
    const run = (async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      for (const name of await readdir(this.directory)) {
        if (!/^[a-f0-9-]{36}\.[a-z0-9]+\.json$/.test(name)) continue;
        try {
          const entry = JSON.parse(await readFile(join(this.directory, name), "utf8")) as Entry;
          mediaInfo.parse(entry);
          if (entry.path !== join(this.directory, name.slice(0, -5)) || !Number.isFinite(entry.created)) continue;
          const s = await stat(entry.path);
          if (s.isFile() && s.size === entry.size && Date.now() - entry.created < this.limits.ttl) this.entries.set(entry.path, entry);
        } catch { /* An incomplete cache entry never grants access. */ }
      }
      await this.prune();
    })();
    this.initialized = run;
    void run.catch(() => { if (this.initialized === run) this.initialized = undefined; });
    return run;
  }
  async prune(now = Date.now(), reserve = 0) {
    let total = [...this.entries.values()].reduce((n, e) => n + e.size, 0);
    for (const e of [...this.entries.values()].sort((a, b) => a.created - b.created)) {
      if (now - e.created < this.limits.ttl && total + reserve <= this.limits.capacity) continue;
      this.entries.delete(e.path); total -= e.size;
      await rm(e.path, { force: true }); await rm(e.path + ".json", { force: true });
    }
    // Remove orphan/partial files only inside the dedicated cache and only our UUID names.
    for (const name of await readdir(this.directory).catch(() => [])) {
      if (!/^[a-f0-9-]{36}\.[a-z0-9]+(?:\.json|\.part)?$/.test(name)) continue;
      const p = join(this.directory, name);
      if (this.partials.has(p.replace(/(?:\.part|\.json)$/, ""))) continue;
      if (!this.entries.has(p.replace(/\.json$/, ""))) await rm(p, { force: true });
    }
  }
  private async target(input: Target, api: PaseoApi) {
    const ev = input.eventId ? this.store.state.events.find(e => e.id === input.eventId) : undefined;
    if (input.eventId && !ev) throw Error("事件不存在");
    const host = await this.remote.normalizeHost(api, input.serverId ?? ev?.serverId);
    if (ev && input.serverId !== undefined && host !== await this.remote.normalizeHost(api, ev.serverId)) throw Error("事件与主机不匹配");
    if (ev && input.agentId && input.agentId !== ev.agentId) throw Error("事件与对话不匹配");
    return { serverId: host, agentId: input.agentId ?? ev?.agentId, eventId: ev?.id };
  }
  private async authorized(input: Target, api: PaseoApi) {
    await this.init();
    const path = normalizeMediaPath(input.path);
    const cached = this.entries.get(path);
    if (!cached) assertPublicPath(path);
    const target = await this.target(input, api);
    if (target.serverId) throw Error("请先用 watch_fetch_media 获取远端文件并缓存");
    const file = await realpath(path);
    if (!cached || file !== path) assertPublicPath(file);
    if (cached && Date.now() - cached.created >= this.limits.ttl) { this.entries.delete(path); throw Error("缓存已过期，请重新获取"); }
    if (!cached || file !== path) {
      const roots = [...this.settings().mediaExtraAllowedDirs];
      if (target.agentId) {
        const ref = api.agents.ref(target.agentId);
        const current = await guardedRead(api, `agent:${target.agentId}`, () => ref.refresh());
        if (!current?.agent) throw Error("目标对话不存在");
        if (current.agent.cwd || ref.cwd) roots.push(current.agent.cwd || ref.cwd!);
      }
      // Secret checks remain mandatory even when the user opts into all paths.
      if (!this.settings().mediaAllowAllPaths) {
        const canonical = await Promise.all(roots.map(p => realpath(normalizeMediaPath(p)).catch(() => "")));
        if (!canonical.some(root => root && within(file, root))) throw Error("文件不在该对话工作区或用户允许的目录内");
      }
    }
    const [kind, mime] = spec(file);
    const handle = await open(file, "r");
    try {
      // Re-resolve after open to reject link swaps between authorization and opening.
      if (await realpath(path) !== file) throw Error("文件路径已改变，请重试");
      const s = await handle.stat();
      const current = await stat(file);
      if (s.ino !== current.ino || s.dev !== current.dev) throw Error("文件已改变，请重试");
      if (cached && version(s) !== cached.version) throw Error("缓存文件已改变，请重新获取");
      if (!s.isFile() || s.size > Math.min(this.limits.capacity, kind === "text" ? 2 * MiB : MEDIA_LIMIT)) throw Error("文件不是普通文件或超过体积限制");
      return { handle, info: { path: file, title: cached?.title ?? basename(file), kind, mime, size: s.size, version: version(s) } satisfies Info };
    } catch (err) { await handle.close(); throw err; }
  }
  async inspect(input: Target, api: PaseoApi) {
    if (input.transferId && this.cancelled.has(input.transferId)) throw Error("媒体传输已取消");
    const a = await this.authorized(input, api); await a.handle.close();
    if (input.transferId && this.cancelled.has(input.transferId)) throw Error("媒体传输已取消");
    return a.info;
  }
  async chunk(input: Target & { version: string; offset: number; length: number }, api: PaseoApi) {
    if (input.transferId && this.cancelled.has(input.transferId)) throw Error("媒体传输已取消");
    if (!Number.isSafeInteger(input.offset) || input.offset < 0 || !Number.isInteger(input.length) || input.length < 1 || input.length > CHUNK_BYTES) throw Error("无效的分片范围");
    const a = await this.authorized(input, api);
    try {
      if (input.transferId && this.cancelled.has(input.transferId)) throw Error("媒体传输已取消");
      if (a.info.version !== input.version) throw Error("文件已改变，请重新获取");
      const bytes = Buffer.alloc(Math.min(input.length, Math.max(0, a.info.size - input.offset)));
      const { bytesRead } = await a.handle.read(bytes, 0, bytes.length, input.offset);
      if (version(await a.handle.stat()) !== input.version) throw Error("文件已改变，请重新获取");
      return new Uint8Array(bytes.subarray(0, bytesRead));
    } finally { await a.handle.close(); }
  }
  async fetch(input: Target, api: PaseoApi, signal?: AbortSignal) {
    const id = input.transferId ?? randomUUID();
    for (const [key, at] of this.cancelled) if (at < Date.now() - 300_000) this.cancelled.delete(key);
    if (this.cancelled.has(id) || this.stopped) throw new Error("媒体传输已取消");
    if (this.consumers.has(id)) throw new Error("传输标识已使用");
    const consumer = new AbortController();
    this.consumers.set(id, consumer);
    const key = JSON.stringify([input.serverId ?? null, input.agentId ?? null, input.eventId ?? null, input.path]);
    let job = this.jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const created = { controller, consumers: new Set<string>(), promise: undefined as unknown as Promise<Info & { localUrl: string; block: string }> };
      created.promise = this.runTransfer(input, api, controller.signal).finally(() => { if (this.jobs.get(key) === created) this.jobs.delete(key); });
      this.jobs.set(key, created); job = created;
    }
    job.consumers.add(id);
    try {
      return await deadline(job.promise, this.network.transferMs + 6000, AbortSignal.any([consumer.signal, ...(signal ? [signal] : [])]));
    } finally {
      this.consumers.delete(id); job.consumers.delete(id);
      if (!job.consumers.size) job.controller.abort(new Error("媒体传输已取消"));
    }
  }
  cancel(transferId: string) {
    this.cancelled.set(transferId, Date.now());
    while (this.cancelled.size > 1024) this.cancelled.delete(this.cancelled.keys().next().value!);
    this.consumers.get(transferId)?.abort(new Error("媒体传输已取消"));
    return { ok: true };
  }
  private async runTransfer(input: Target, api: PaseoApi, signal: AbortSignal) {
    signal = AbortSignal.any([this.lifetime.signal, signal]);
    // Waiting for a slot has its own short deadline; it does not consume the transfer budget.
    const release = await this.budget.acquire(signal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("媒体传输超时")), this.network.transferMs);
    signal = AbortSignal.any([signal, controller.signal]);
    let reservation = 0;
    try {
      await this.init(); signal?.throwIfAborted();
      const target = await this.target(input, api);
      let sourcePath = input.path;
      if (/^file:/i.test(sourcePath)) {
        const url = new URL(sourcePath);
        if (url.hostname) throw Error("禁止网络文件 URL");
        sourcePath = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, "$1");
      }
      // Validate remote path spelling without interpreting it using the origin OS.
      if (!this.entries.has(sourcePath) || target.serverId) assertPublicPath(sourcePath);
      if (!/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(sourcePath) || sourcePath.includes("\0")) throw Error("请指定绝对路径");
      let peer: Awaited<ReturnType<typeof openPeerMedia>> | undefined;
      const closePeer = async () => { const current = peer; peer = undefined; await current?.close().catch(() => {}); };
      const connect = async () => {
        if (!target.serverId || peer) return;
        const pending = this.peer(target.serverId);
        let expired = false;
        // A late channel creation must be closed even if its owner has already timed out.
        void pending.then(p => { if (expired || signal.aborted) void p.close().catch(() => {}); }, () => {});
        peer = await deadline(pending, this.network.chunkMs, signal, () => { expired = true; });
      };
      const abort = () => { void closePeer(); };
      signal!.addEventListener("abort", abort, { once: true });
      const request = { path: sourcePath, agentId: target.agentId };
      const read = async <T>(method: string, query: Target, local: () => Promise<T>): Promise<T> => {
        for (let attempt = 0; ; attempt++) {
          signal.throwIfAborted();
          try {
            await connect();
            return await guardedRead(peer ?? api, `media:${method}:${JSON.stringify(query)}`, () => peer ? peer.invoke(method, query) as Promise<T> : local(), this.network.chunkMs, signal);
          } catch (error) {
            signal.throwIfAborted();
            const message = error instanceof Error ? error.message : String(error);
            if (attempt >= 2 || !/timeout|timed out|超时|network|connection|socket|transport|econn|offline|temporar/i.test(message + String((error as { code?: string })?.code ?? ""))) throw error;
            // Retire the timed-out transport before opening a replacement. Completed chunks stay on disk.
            await closePeer();
            await pause(backoff(attempt + 1, this.network.retryBaseMs, 2000), signal);
          }
        }
      };
      let destination: string | undefined;
      try {
        signal!.throwIfAborted();
        const info = mediaInfo.parse(await read(inspectMediaRpc.name, request, () => this.inspect(request, api)));
        if (!this.entries.has(info.path) || target.serverId) assertPublicPath(info.path);
        const [kind, mime] = spec(info.path);
        if (info.size > Math.min(MEDIA_LIMIT, this.limits.capacity, kind === "text" ? 2 * MiB : MEDIA_LIMIT)) throw Error("文件超过体积限制");
        await this.exclusive(async () => {
          await this.prune(Date.now(), info.size + this.reserved);
          const used = [...this.entries.values()].reduce((sum, entry) => sum + entry.size, 0);
          if (used + this.reserved + info.size > this.limits.capacity) throw Error("媒体缓存空间不足，请稍后重试");
          this.reserved += info.size; reservation = info.size;
        });
        destination = join(this.directory, randomUUID() + extname(info.path).toLowerCase());
        this.partials.add(destination);
        const out = await open(destination + ".part", "wx", 0o600);
        try {
          for (let offset = 0; offset < info.size;) {
            signal?.throwIfAborted(); if (this.stopped) throw Error("媒体服务已关闭");
            const length = Math.min(CHUNK_BYTES, info.size - offset);
            const query = { ...request, version: info.version, offset, length };
            const bytes = await read(readMediaChunkRpc.name, query, () => this.chunk(query, api));
            if (!(bytes instanceof Uint8Array) || bytes.length !== length) throw Error("媒体分片不完整或协议不兼容");
            let written = 0;
            while (written < bytes.length) { const result = await out.write(bytes, written, bytes.length - written, offset + written); if (!result.bytesWritten) throw Error("缓存写入失败"); written += result.bytesWritten; }
            offset += length;
          }
        } finally { await out.close(); }
        signal?.throwIfAborted();
        await rename(destination + ".part", destination);
        const s = await stat(destination);
        const entry: Entry = { ...info, kind, mime, path: destination, version: version(s), created: Date.now(), source: { ...request, serverId: target.serverId } };
        await writeFile(destination + ".json", JSON.stringify(entry), { mode: 0o600 });
        this.entries.set(destination, entry);
        return { ...mediaInfo.parse(entry), localUrl: await this.endpoint(entry.path), block: "```fanframe-media\n" + JSON.stringify({ path: entry.path, title: entry.title }) + "\n```" };
      } catch (err) {
        if (destination) { this.entries.delete(destination); await rm(destination + ".part", { force: true }); await rm(destination, { force: true }); await rm(destination + ".json", { force: true }); }
        throw err;
      } finally { if (destination) this.partials.delete(destination); signal!.removeEventListener("abort", abort); await closePeer(); }
    } finally { clearTimeout(timer); this.reserved -= reservation; release(); }
  }
  async list(input: { serverId?: string | null; agentId?: string; eventId?: string; limit?: number }, api: PaseoApi) {
    const target = await this.target({ ...input, path: "/unused" }, api);
    if (!target.agentId) throw Error("请指定 agentId 或 eventId");
    const note = "仅列出不可信路径线索，尚未读取文件；明确请求后调用 watch_fetch_media。";
    if (input.eventId) {
      const event = this.store.state.events.find(e => e.id === input.eventId)!;
      const references = parseMediaReferences(event.detail || event.summary).filter(p => {
        try { assertPublicPath(p.path); return true; } catch { return false; }
      }).slice(0, 100).map(p => ({ ...p, serverId: target.serverId, agentId: target.agentId, eventId: event.id, turnId: event.turnId }));
      if (references.length) return { references, note };
    }
    const connection = await this.remote.apiFor(api, target.serverId);
    try {
      const timeline = await guardedRead(connection.api, `timeline:${target.agentId}`, () => connection.api.agents.ref(target.agentId!).timeline.refetch({ direction: "tail", limit: input.limit ?? 30 }));
      const references: unknown[] = [];
      for (const row of timeline.entries) {
        const item = row.item as unknown as Record<string, unknown>;
        const paths = typeof item.text === "string" ? parseMediaReferences(item.text) : [];
        if (item.type === "plugin" && item.kind === "fanframe-rich-message") {
          const segments = (item.data as { segments?: { kind: string; path?: string; title?: string }[] })?.segments;
          for (const segment of segments ?? []) if (segment.kind === "media" && segment.path) paths.push({ path: segment.path, title: segment.title ?? basename(segment.path) });
        }
        // Only extract known attachment fields, never traverse arbitrary tool output objects.
        const attachments = item.attachments;
        if (Array.isArray(attachments)) for (const a of attachments) {
          const path = a?.path ?? a?.filePath;
          if (typeof path === "string") paths.push({ path, title: typeof a.name === "string" ? a.name : basename(path) });
        }
        const detail = item.detail as { type?: string; filePath?: string } | undefined;
        if (item.type === "tool_call" && detail && ["read", "write", "edit"].includes(detail.type ?? "") && typeof detail.filePath === "string") {
          paths.push({ path: detail.filePath, title: basename(detail.filePath) });
        }
        for (const p of paths) {
          try { assertPublicPath(p.path); references.push({ ...p, serverId: target.serverId, agentId: target.agentId, turnId: row.turnId }); } catch { /* Do not expose secret path candidates. */ }
          if (references.length >= 100) break;
        }
        if (references.length >= 100) break;
      }
      return { references, note };
    } finally { await connection.release(); }
  }
  async endpoint(path: string) {
    await this.init();
    if (!this.entries.has(path)) throw Error("仅可访问明确获取的缓存文件");
    if (!this.http) {
      const http = createServer((req, res) => { void this.serve(req, res).catch(() => { if (!res.headersSent) res.writeHead(404); res.end(); }); });
      this.http = http;
      try { await new Promise<void>((ok, fail) => { http.once("error", fail); http.listen(0, "127.0.0.1", ok); }); }
      catch (err) { this.http = undefined; http.close(); throw err; }
      http.unref();
    }
    const addr = this.http.address(); if (!addr || typeof addr === "string") throw Error("媒体端点未就绪");
    return `http://127.0.0.1:${addr.port}/${this.token}/${basename(path)}`;
  }
  private async serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox"); res.setHeader("Referrer-Policy", "no-referrer");
    const addr = this.http?.address();
    if (!addr || typeof addr === "string" || req.headers.host !== `127.0.0.1:${addr.port}` || req.headers.origin || req.headers["sec-fetch-site"] === "cross-site") { res.writeHead(403).end(); return; }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { Allow: "GET, HEAD" }).end(); return; }
    const match = req.url?.match(/^\/([a-f0-9]{64})\/([a-f0-9-]{36}\.[a-z0-9]+)$/);
    const entry = match && match[1] === this.token ? this.entries.get(join(this.directory, match[2]!)) : undefined;
    if (!entry || Date.now() - entry.created >= this.limits.ttl) { res.writeHead(404).end(); return; }
    if (await realpath(entry.path) !== entry.path) { res.writeHead(404).end(); return; }
    const handle = await open(entry.path, "r");
    try {
      const s = await handle.stat();
      if (!s.isFile() || version(s) !== entry.version) { res.writeHead(404).end(); return; }
      const range = parseRange(req.headers.range, entry.size);
      if (!range) { res.writeHead(416, { "Content-Range": `bytes */${entry.size}` }).end(); return; }
      res.setHeader("Accept-Ranges", "bytes"); res.setHeader("Content-Type", entry.mime);
      res.setHeader("Content-Disposition", `${entry.kind === "file" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(entry.title).replace(/'/g, "%27")}`);
      res.setHeader("Content-Length", range.end - range.start + 1);
      if (req.headers.range) res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${entry.size}`);
      res.writeHead(req.headers.range ? 206 : 200);
      if (req.method === "HEAD" || !entry.size) { res.end(); return; }
      await new Promise<void>((ok, fail) => {
        const stream = handle.createReadStream({ start: range.start, end: range.end, autoClose: false });
        res.once("close", () => { stream.destroy(); ok(); }); stream.once("error", fail); stream.pipe(res); stream.once("end", ok);
      });
    } finally { await handle.close(); }
  }
  async dispose() {
    this.stopped = true; this.lifetime.abort(); clearInterval(this.timer);
    this.http?.closeAllConnections();
    if (this.http) await new Promise<void>(ok => this.http!.close(() => ok()));
    await this.serial;
    await Promise.allSettled([...this.jobs.values()].map(job => job.promise));
    if (this.initialized) {
      await this.initialized.catch(() => {});
      await this.prune().catch(() => {});
    }
  }
}
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header) return { start: 0, end: size - 1 };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2]) || !size) return null;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] ? (m[2] ? Number(m[2]) : size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}
