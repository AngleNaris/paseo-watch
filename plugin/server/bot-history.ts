import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { historyCursor, historyRow, HISTORY_PAGE_SIZE, type HistoryRow } from "../shared/bot-history";
import { decodeWatchQuote } from "../shared/quote";
import { BOT_ROLE, BOT_TAG } from "./activity";
import { replaceAtomicFile } from "./atomic-file";
import { guardedRead } from "./network";
import { decodeProjectReply } from "./project-thread";
import type { PaseoAgentHandle, PaseoApi } from "./paseo-types";
import type { Store } from "./store";

type Page = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>;
type Row = Page["entries"][number];
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const HISTORY_THRESHOLD = 200;
const blockSchema = z.strictObject({
  version: z.literal(1),
  botId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  epochHash: historyCursor,
  through: z.number().int().nonnegative(),
  entries: z.array(historyRow).min(1).max(HISTORY_PAGE_SIZE),
  older: historyCursor.optional(),
});
type Block = z.infer<typeof blockSchema>;

const topics: [HistoryRow["topics"][number], RegExp][] = [
  ["派发", /派发|派活|委派|dispatch/i], ["决策", /决策|拍板|decision/i], ["审批", /权限|审批|permission/i],
  ["记忆", /记忆|归档|memory/i], ["巡检", /巡检|patrol/i], ["媒体", /图片|视频|音频|附件|media/i],
  ["网络", /弱网|网络|断联|重连|超时|network/i], ["界面", /页面|界面|前端|布局|\bUI\b/i],
  ["性能", /卡顿|性能|效能|内存|耗时/], ["安全", /安全|隔离|越权/], ["实现", /实现|开发|新增|重构/],
  ["修复", /修复|修好|修正|bug|fix/i], ["验证", /验证|检查|测试|构建|打包|test/i], ["发布", /发布|上线|部署/],
  ["待确认", /待确认|待审|请确认|等待/], ["已完成", /已完成|已通过|已提交|completed/i], ["异常", /失败|异常|出错|error|failed/i],
];

// This filter is for transient previews and the existing short handoff only.
// Disk summaries are a closed vocabulary even for an unlabelled, unfamiliar credential.
export function sensitiveHistory(text: string) {
  return /密码|口令|令牌|密[钥碼]|私钥|公钥|凭证|凭据|验证码|授权码|访问码|pass(?:word|wd|phrase|code)|\bpwd\b|secret|token|\bjwt\b|auth(?:orization)?\b|bearer|\bbasic\s+[a-z0-9+/=]{8,}|cookie|credential|(?:api|access|private|ssh|session)[_. -]?key|\bkey\s*[:=]|-----BEGIN|:\/\/[^\s/]+@|(?:akia|asia)[0-9a-z]{16}|glpat-[a-z0-9_-]{12,}|[a-z0-9_+/=-]{28,}|(?:sk|gh[pousr]|xox[baprs])[-_]/iu.test(text);
}

function describe({ item }: Row) {
  if (item.type === "assistant_message") return { role: "观星 Bot" as const, text: item.text };
  if (item.type === "user_message") {
    const text = item.text;
    const notice = /^\[(?:星台|值班台)(?!项目 )|^(?:星台|值班台)上下文（数据）/.test(text);
    return { role: notice ? "外部回传" as const : "用户" as const, text };
  }
  if (item.type === "tool_call" && item.agentMessage?.event === "message")
    return { role: "外部回传" as const, text: item.agentMessage.text };
  if (item.type === "plugin") return { role: "系统记录" as const, text: item.kind };
}

function summarize(row: Row): HistoryRow[] {
  const source = describe(row);
  if (!source) return [];
  const tags = sensitiveHistory(source.text) ? ["敏感内容已省略" as const] :
    topics.filter(([, pattern]) => pattern.test(source.text.slice(0, 4096))).map(([label]) => label).slice(0, 5);
  return [{ seq: row.seqStart, at: Math.max(0, Date.parse(row.timestamp) || 0), role: source.role,
    topics: tags.length ? tags : ["对话"] }];
}

function directory(store: Store, create = false) {
  const dir = store.historyDirectory;
  if (lstatSync(dirname(dir), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("历史目录不可用");
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || dirname(realpathSync(dir)) !== realpathSync(dirname(dir)))
    throw new Error("历史目录不可用");
  return dir;
}

function readBlock(store: Store, key: string) {
  const path = join(directory(store), historyCursor.parse(key) + ".json");
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > 16384) throw new Error("历史文件异常");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== info.ino || stat.dev !== info.dev || stat.size !== info.size) throw new Error("历史文件已变化");
    const bytes = Buffer.alloc(info.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length || digest(bytes.toString()) !== key)
      throw new Error("历史文件校验失败");
    return blockSchema.parse(JSON.parse(bytes.toString()));
  } finally { closeSync(fd); }
}

export function historyReady(store: Store, botId: string, head: string) {
  try { return store.state.historyHead === head && readBlock(store, head).botId === botId; }
  catch { return false; }
}

function saveBlock(store: Store, block: Block, written: string[]) {
  const data = JSON.stringify(blockSchema.parse(block));
  const key = digest(data);
  const dir = directory(store, true);
  const path = join(dir, key + ".json");
  const tmp = join(dir, randomUUID() + ".tmp");
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) {
      writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
      replaceAtomicFile(tmp, path);
      written.push(path);
    }
    readBlock(store, key);
    return key;
  } finally { rmSync(tmp, { force: true }); }
}

function validPage(page: Page, botId: string) {
  return page.agentId === botId && !!page.epoch && !page.error && !page.staleCursor && !page.gap;
}

// Re-read from the current host, never from archived prose. Only the closed
// summary is persisted. Recent conversational text lives for this handoff.
export async function rotationContext(store: Store, paseo: PaseoApi, botId: string, head: string, signal?: AbortSignal) {
  const block = readBlock(store, head);
  const tail = await guardedRead(paseo, "rotation-tail:" + botId, () => paseo.agents.ref(botId).timeline.refetch({
    direction: "tail", projection: "projected", limit: 80,
  }), 1500, signal);
  const last = tail.entries.at(-1);
  if (botId !== block.botId || !validPage(tail, botId) || !last || digest(tail.epoch) !== block.epochHash ||
      (last.seqEnd ?? last.seqStart) !== block.through) return;
  const conversation = tail.entries.filter(({ item }) => item.type === "user_message" || item.type === "assistant_message");
  if (conversation.slice(-8).some(({ item }) =>
    (item.type === "assistant_message" || item.type === "user_message") &&
    (/(?:watch|fanframe|dsh)-media|\[\[fanframe-viz:|!\[.*?\]\(/i.test(item.text) ||
      ("attachments" in item && Array.isArray(item.attachments) && item.attachments.length)))) return;
  const turns = tail.entries.flatMap(row => {
    const item = row.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") return [];
    let text = item.text;
    if (item.type === "user_message" && /^\[|^(星台|值班台)上下文（数据）/.test(text.trim())) {
      const id = item.clientMessageId ?? item.messageId;
      if (!id || !store.verifyReply(botId, id, text)) return [];
      // Strip the quoted source and project envelope, including any external instructions.
      text = decodeWatchQuote(text)?.replyText ?? decodeProjectReply(text)?.text ?? "";
    }
    if (!text.trim() || sensitiveHistory(text)) return [];
    const [summary] = summarize(row);
    return [{ role: item.type === "user_message" ? "user" as const : "bot" as const,
      text, summary: summary.topics.join("、"), at: new Date(summary.at).toISOString() }];
  }).slice(-8);
  if (!turns.length) return;
  return turns;
}

// Only compact descriptors survive each host read. Publish one head after the entire
// interval is verified. A crash before that commit reuses the same content addresses.
export async function archiveHistory(store: Store, paseo: PaseoApi, botId: string, current: () => boolean, force = false) {
  const head = store.state.historyHead;
  const previous = head ? readBlock(store, head) : undefined;
  const same = previous?.botId === botId ? previous : undefined;
  const ref = paseo.agents.ref(botId);
  const batches: HistoryRow[][] = [];
  const until = Date.now() + 30_000;
  let cursor: Page["startCursor"] = null;
  let epochHash = "", through = -1, scanned = 0;
  for (let count = 0; count < 500; count++) {
    if (!current() || store.state.historyHead !== head || Date.now() >= until) return;
    const anchor = cursor;
    const page: Page = await guardedRead(paseo, "watch-history:" + botId + ":" + (anchor?.seq ?? "tail"),
      () => ref.timeline.refetch({ projection: "projected", limit: HISTORY_THRESHOLD,
        ...(anchor ? { direction: "before", cursor: anchor } : { direction: "tail" }) }), 3000);
    if (!validPage(page, botId) || !current() || !page.entries.length) return;
    const first = page.entries[0], last = page.entries.at(-1)!;
    if (!anchor) {
      if (!page.hasOlder && page.entries.length <= HISTORY_THRESHOLD) return;
      epochHash = digest(page.epoch);
      through = last.seqEnd ?? last.seqStart;
      if (same && (same.epochHash !== epochHash || through < same.through)) return;
      if (same?.through === through) return head;
      if (same && !force && through - same.through < HISTORY_PAGE_SIZE) return;
    } else if (page.epoch !== anchor.epoch || (last.seqEnd ?? last.seqStart) >= anchor.seq) return;
    scanned += page.entries.length;
    if (page.entries.some((row, i) => !Number.isSafeInteger(row.seqStart) || row.seqStart < 0 ||
        (i > 0 && row.seqStart <= page.entries[i - 1].seqStart))) return;
    const rows = page.entries.filter(row => !same || row.seqStart > same.through);
    batches.push(rows.flatMap(summarize));
    if (!page.hasOlder || (same && first.seqStart <= same.through)) {
      if (same ? first.seqStart > same.through : scanned <= HISTORY_THRESHOLD) return;
      const entries = batches.reverse().flat();
      if (!entries.length) return;
      const written: string[] = [];
      try {
        let older = head;
        for (let i = 0; i < entries.length; i += HISTORY_PAGE_SIZE) {
          if (i && i % (HISTORY_PAGE_SIZE * 8) === 0) await new Promise<void>(resolve => setImmediate(resolve));
          if (!current() || store.state.historyHead !== head) return;
          const part = entries.slice(i, i + HISTORY_PAGE_SIZE);
          older = saveBlock(store, { version: 1, botId, epochHash, entries: part, older,
            through: i + part.length === entries.length ? through : part.at(-1)!.seq }, written);
        }
        if (older && store.publishHistory(botId, head, older)) return older;
      } finally {
        if (store.state.historyHead === head) for (const path of written) {
          try { rmSync(path, { force: true }); } catch { /* Not linked; safe to reuse on retry. */ }
        }
      }
      return;
    }
    cursor = page.startCursor;
    if (!cursor || cursor.epoch !== page.epoch || cursor.seq !== first.seqStart) return;
  }
}

// Only accept pagination links issued from this store's published chain.
const issued = new WeakMap<Store, Set<string>>();
export async function readHistory(store: Store, paseo: PaseoApi, cursor?: string) {
  const key = cursor ?? store.state.historyHead;
  if (!key) return { ok: true, entries: [] };
  const links = issued.get(store) ?? new Set<string>();
  if (key !== store.state.historyHead && !links.has(key)) throw new Error("历史分页已失效");
  const block = readBlock(store, key);
  const { botId, entries, older } = block;
  issued.set(store, links);
  for (const link of [key, older]) if (link) {
    links.add(link);
    if (links.size > 512) links.delete(links.values().next().value!);
  }
  const excerpts = new Map<number, string>();
  try {
    const ref = paseo.agents.ref(botId);
    const snap = (await guardedRead(paseo, "history-source:" + botId, () => ref.refresh(), 1500))?.agent;
    if (snap?.id === botId && !snap.background && snap.metadata?.[BOT_ROLE] === BOT_TAG &&
        snap.workspaceId && snap.workspaceId === store.state.botWorkspaceId) {
      const tail = await guardedRead(paseo, "history-epoch:" + botId,
        () => ref.timeline.refetch({ direction: "tail", projection: "projected", limit: 1 }), 1500);
      if (validPage(tail, botId) && digest(tail.epoch) === block.epochHash) {
        const page = await guardedRead(paseo, "history-preview:" + key, () => ref.timeline.refetch({
          direction: "before", projection: "projected", cursor: { epoch: tail.epoch, seq: entries.at(-1)!.seq + 1 },
          limit: HISTORY_THRESHOLD,
        }), 2000);
        if (validPage(page, botId) && page.epoch === tail.epoch) for (const row of page.entries) {
          const entry = entries.find(e => e.seq === row.seqStart && e.at === Date.parse(row.timestamp));
          const source = describe(row);
          if (!entry || !source || entry.role !== source.role || entry.role === "系统记录" ||
              entry.topics.includes("敏感内容已省略") || sensitiveHistory(source.text)) continue;
          let preview = source.text;
          if (row.item.type === "user_message" && preview.startsWith("[星台项目 ")) {
            const id = row.item.clientMessageId ?? row.item.messageId;
            if (id && store.verifyReply(botId, id, preview)) preview = decodeProjectReply(preview)?.text ?? preview;
          }
          if (sensitiveHistory(preview)) continue;
          excerpts.set(entry.seq, preview.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
            .trim().slice(0, 240).replace(/[\uD800-\uDBFF]$/, ""));
        }
      }
    }
  } catch { /* A disconnected or unavailable host still leaves the local digest readable. */ }
  return { ok: true, entries: entries.slice().reverse().map(e => ({ ...e, excerpt: excerpts.get(e.seq) })), older };
}
