import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

// DSH's ACP client admits MCP initialize.instructions as literal system-prompt
// sections. Its 32 KiB limit includes a server heading. Never put the prompt
// in command arguments, the workspace, a tool description or a user message.
const SECTION_BYTES = 32_000;
function sections(text: string) {
  const bytes = Buffer.from(text);
  if (bytes.length > SECTION_BYTES * 32) throw Error("保留的对话超出 DSH 可安全注入的范围");
  const parts: string[] = [];
  for (let at = 0; at < bytes.length;) {
    let end = Math.min(at + SECTION_BYTES, bytes.length);
    if (end < bytes.length) {
      const line = bytes.lastIndexOf(10, end - 1);
      if (line >= at + SECTION_BYTES / 2) end = line + 1;
      else while ((bytes[end] & 0xc0) === 0x80) end--;
    }
    parts.push(bytes.toString("utf8", at, end));
    if (parts.length > 32) throw Error("保留的对话超出 DSH 可安全注入的范围");
    at = end;
  }
  return parts;
}

type Entry = { agentId: string; name: string; instructions: string };
export class DshInstructions {
  private readonly grants = new Map<string, Entry>();
  private http?: ReturnType<typeof createServer>;
  private starting?: Promise<void>;
  private disposed = false;

  static check(prompt: string) { sections(prompt); }

  async open(agentId: string, prompt: string) {
    if (this.disposed) throw Error("观星 Bot 已停止");
    const parts = sections(prompt);
    if (!this.http) {
      const http = this.http = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
        void this.serve(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
      });
      this.starting = new Promise<void>((resolve, reject) => {
        http.once("error", reject);
        http.listen(0, "127.0.0.1", () => {
          if (this.disposed) http.close();
          else http.unref();
          resolve();
        });
      }).catch(err => { this.http = undefined; throw err; });
    }
    await this.starting;
    const address = this.http?.address();
    if (this.disposed || !address || typeof address === "string") throw Error("DSH 上下文服务不可用");
    this.revoke(agentId);
    const url = `http://127.0.0.1:${address.port}/instructions`;
    return Object.fromEntries(parts.map((instructions, index) => {
      const name = "watch_context_" + String(index + 1).padStart(2, "0");
      const authorization = "Bearer " + randomBytes(32).toString("hex");
      this.grants.set(authorization, { agentId, name, instructions });
      return [name, { type: "http" as const, url, headers: { Authorization: authorization } }];
    }));
  }

  revoke(agentId: string) {
    for (const [token, grant] of this.grants) if (grant.agentId === agentId) this.grants.delete(token);
  }

  dispose() {
    this.disposed = true;
    this.grants.clear();
    this.http?.close();
    this.http?.closeAllConnections();
    this.http = undefined;
  }

  private async serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    const auth = req.headers.authorization ?? "";
    const entry = this.grants.get(auth);
    if (!entry || req.url !== "/instructions" || req.headers.origin !== undefined ||
        req.headers.host !== "127.0.0.1:" + req.socket.localPort || req.socket.remoteAddress !== "127.0.0.1") {
      res.writeHead(403).end(); return;
    }
    if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }).end(); return; }
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") { res.writeHead(415).end(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) { res.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    if (this.grants.get(auth) !== entry) { res.writeHead(403).end(); return; }
    const { jsonrpc, method, id, params } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (jsonrpc !== "2.0" || typeof method !== "string") { res.writeHead(400).end(); return; }
    if (id === undefined) { res.writeHead(202).end(); return; }
    const result = method === "initialize" ? {
      protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(params?.protocolVersion)
        ? params.protocolVersion : "2025-06-18",
      capabilities: { tools: {} }, serverInfo: { name: entry.name, version: "1.0.0" }, instructions: entry.instructions,
    } : method === "tools/list" ? { tools: [] } : method === "ping" ? {} : undefined;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc, id, ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }));
  }
}
