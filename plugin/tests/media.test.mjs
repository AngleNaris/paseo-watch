import "./backend-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, stat, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { get } from "node:http";
import { pathToFileURL } from "node:url";
const { WatchMedia, assertPublicPath, normalizeMediaPath, parseRange, sanitizeDownloadFileName, buildContentDisposition, localMediaEndpoint, CHUNK_BYTES } = await import("../server/media.ts");
const { parseWatchRichContent, buildTailPreview } = await import("../shared/richContent.ts");
const { parseMediaReferences } = await import("../shared/media.ts");
const { WatchSettingsSchema } = await import("../shared/contracts.ts");
const { Store } = await import("../server/store.ts");

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "watch-media-test-"));
  const root = join(dir, "workspace"); await mkdir(root);
  const settings = WatchSettingsSchema.parse(options.settings ?? {});
  const store = new Store(join(dir, "state.json")); store.rememberSelf("self");
  const api = { agents: { ref: id => ({ cwd: root, refresh: async () => id === "missing" ? null : ({ agent: { cwd: root } }), timeline: { refetch: async () => ({ entries: options.rows ?? [] }) } }) } };
  const remote = { normalizeHost: async (_, sid) => sid && sid !== "self" ? sid : null,
    apiFor: async (_, sid) => ({ api, release: async () => { releases++; } }) };
  let releases = 0;
  const media = new WatchMedia(store, () => settings, remote, join(dir, "media-cache"), options.peer, options.limits, options.network);
  const services = [media];
  t.after(async () => { for (const service of services.reverse()) await service.dispose(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  return { media, dir, root, api, store, settings, remote, services, releases: () => releases };
}

test("FanFrame and dsh blocks preserve prose, optional host metadata, Windows/POSIX and text kinds", () => {
  const text = '开始\n```fanframe-media\n{"path":"C:/exports/pic.png","title":"星图","serverId":"srv_remote"}\n```\n中间\n```dsh-media\n{"path":"/work/report.txt","title":"报告"}\n```\n结束';
  const parsed = parseWatchRichContent(text);
  assert.equal(parsed.hasMedia, true); assert.deepEqual(parsed.segments.map(s => s.kind), ["markdown", "media", "markdown", "media", "markdown"]);
  assert.equal(parsed.segments[1].serverId, "srv_remote"); assert.equal(parsed.segments[3].mediaKind, "text");
  assert.equal(parseMediaReferences(text).length, 2);
  for (const path of ["relative.txt", "javascript:alert(1)", "https://example.com/file.pdf", "//server/share/pic.png"]) {
    const block = '```fanframe-media\n' + JSON.stringify({ path }) + '\n```';
    assert.equal(parseWatchRichContent(block).hasMedia, false); assert.equal(parseMediaReferences(block).length, 0);
  }
  assert.equal(parseWatchRichContent('```dsh-media\n{broken}\n```').hasMedia, false);
  assert.equal(parseWatchRichContent('```fanframe-media\nnull\n```').hasMedia, false);
});

test("buildTailPreview strips inline markdown syntax while preserving readable text", () => {
  const sample = [
    "### 检查摘要",
    "- **进度**：全部检查通过",
    "- **收尾**：临时构建目录已清理，临时编译进程已退出，工作树干净。未修改源码或执行 `git push`。查看 [报告](https://example.com/r) 与 __细节__ / ~~旧项~~。",
  ].join("\n");
  const { preview } = buildTailPreview(sample, 190);
  assert.ok(preview.includes("收尾：临时构建目录已清理"), preview);
  assert.ok(preview.includes("执行 git push。"), preview);
  assert.ok(preview.includes("查看 报告 与 细节 / 旧项。"), preview);
  assert.ok(!preview.includes("**"), preview);
  assert.ok(!preview.includes("`"), preview);
  assert.ok(!preview.includes("__"), preview);
  assert.ok(!preview.includes("~~"), preview);
  assert.ok(!preview.includes("###"), preview);
  assert.ok(!/(?:^|\n)-\s/.test(preview), preview);
});

test("credential/hidden private paths stay forbidden regardless of workspace/all-path settings", async t => {
  const f = await fixture(t, { settings: { mediaAllowAllPaths: true } });
  for (const path of [".ssh/photo.png", ".gnupg/report.txt", ".aws/config.json", ".env", ".env.local", "api-token.json", "private_key.txt", "id_rsa", "server.pem", ".paseo/media-cache/fake.txt", ".npmrc.txt", ".pypirc", ".netrc", "_netrc.txt", ".git-credentials", "authorized_keys", "Chrome/Default/Preferences", "credentials.json"]) {
    assert.throws(() => assertPublicPath(join(f.root, path)), /禁止/);
    await assert.rejects(f.media.inspect({ path: join(f.root, path), agentId: "agent" }, f.api), /禁止/);
  }
  for (const path of ["relative.txt", "\\\\host\\share\\a.png", "//host/share/a.png"]) assert.throws(() => normalizeMediaPath(path));
  if (process.platform === "win32") assert.throws(() => normalizeMediaPath("C:\\file.txt:stream"));
});

test("local reads enforce workspace, canonical symlink containment, type and size bounds", async t => {
  const f = await fixture(t);
  const path = join(f.root, "report.txt"); await writeFile(path, "繁星\n<em>纯文本</em>");
  const info = await f.media.inspect({ path, agentId: "agent" }, f.api);
  assert.equal(info.kind, "text");
  const bytes = await f.media.chunk({ path, agentId: "agent", version: info.version, offset: 0, length: info.size }, f.api);
  assert.equal(Buffer.from(bytes).toString(), "繁星\n<em>纯文本</em>");
  const outside = join(f.dir, "outside.txt"); await writeFile(outside, "outside");
  await assert.rejects(f.media.inspect({ path: outside, agentId: "agent" }, f.api), /工作区/);
  await assert.rejects(f.media.inspect({ path, agentId: "missing" }, f.api), /对话不存在/);
  const forbidden = join(f.root, ".ssh"); await mkdir(forbidden); await writeFile(join(forbidden, "secret.txt"), "hidden");
  // Directory junctions need no Windows symlink privilege.
  const link = join(f.root, "ordinary"); await symlink(forbidden, link, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.media.inspect({ path: join(link, "secret.txt"), agentId: "agent" }, f.api), /禁止/);
  const externalLink = join(f.root, "external"); await symlink(f.dir, externalLink, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.media.inspect({ path: join(externalLink, "outside.txt"), agentId: "agent" }, f.api), /工作区/);
  const large = join(f.root, "large.txt"); await writeFile(large, ""); await truncate(large, 2 * 1024 * 1024 + 1);
  await assert.rejects(f.media.inspect({ path: large, agentId: "agent" }, f.api), /体积/);
  const executable = join(f.root, "code.html"); await writeFile(executable, "<script>alert(1)</script>");
  await assert.rejects(f.media.inspect({ path: executable, agentId: "agent" }, f.api), /类型/);
});

test("chunk reads reject invalid offsets, excess size and changed source versions", async t => {
  const f = await fixture(t); const path = join(f.root, "small.txt"); await writeFile(path, "abc");
  const info = await f.media.inspect({ path, agentId: "agent" }, f.api);
  for (const [offset, length] of [[-1, 1], [0, CHUNK_BYTES + 1], [0, 0]]) await assert.rejects(f.media.chunk({ path, agentId: "agent", version: info.version, offset, length }, f.api), /分片/);
  await writeFile(path, "changed");
  await assert.rejects(f.media.chunk({ path, agentId: "agent", version: info.version, offset: 0, length: 3 }, f.api), /改变/);
});

test("explicit local fetch returns a reusable cache path and a standard fenced block", async t => {
  const f = await fixture(t); const path = join(f.root, "local.txt"); await writeFile(path, "cached text");
  const result = await f.media.fetch({ path: pathToFileURL(path).href, agentId: "agent" }, f.api);
  assert.notEqual(result.path, path); assert.equal(await readFile(result.path, "utf8"), "cached text");
  assert.ok(result.block.startsWith("```watch-media\n"));
  assert.deepEqual(parseMediaReferences(result.block), [{ path: result.path, title: "local.txt" }]);
  assert.equal((await f.media.inspect({ path: result.path }, f.api)).kind, "text");
  assert.match(result.localUrl, /^http:\/\/127\.0\.0\.1:/);
});

test("peer fetch uses bounded sequential binary RPC chunks, preserves host and always releases", async t => {
  const peerFixture = await fixture(t); const source = join(peerFixture.root, "video.mp4");
  const bytes = Buffer.alloc(CHUNK_BYTES * 2 + 19, 37); await writeFile(source, bytes);
  const calls = []; let closes = 0;
  const f = await fixture(t, { peer: async sid => {
    assert.equal(sid, "srv_remote_peer");
    return { close: async () => { closes++; }, invoke: async (method, input) => {
      calls.push({ method, ...input });
      return method.endsWith("inspect") ? peerFixture.media.inspect(input, peerFixture.api) : peerFixture.media.chunk(input, peerFixture.api);
    } };
  } });
  const result = await f.media.fetch({ path: source, agentId: "peer-agent", serverId: "srv_remote_peer" }, f.api);
  assert.deepEqual(await readFile(result.path), bytes); assert.equal(closes, 1);
  assert.deepEqual(calls.slice(1).map(c => [c.offset, c.length]), [[0, CHUNK_BYTES], [CHUNK_BYTES, CHUNK_BYTES], [CHUNK_BYTES * 2, 19]]);
  assert.ok(calls.every(c => c.serverId === undefined && c.agentId === "peer-agent"));
});

test("partial, failed and cancelled transfers leave no cache entries or partial files", async t => {
  let closes = 0;
  const f = await fixture(t, { peer: async () => ({ close: async () => { closes++; }, invoke: async method => method.endsWith("inspect") ?
    { path: "/work/movie.mp4", title: "movie.mp4", kind: "video", mime: "video/mp4", size: 20, version: "v" } : new Uint8Array(2) }) });
  await assert.rejects(f.media.fetch({ path: "/work/movie.mp4", agentId: "agent", serverId: "remote" }, f.api), /分片不完整/);
  assert.deepEqual(await readdir(f.media.directory), []); assert.equal(closes, 1);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(f.media.fetch({ path: "/work/movie.mp4", serverId: "remote" }, f.api, abort.signal));
});

test("one transient chunk failure retries only that offset and preserves already downloaded chunks", async t => {
  const bytes = Buffer.alloc(CHUNK_BYTES * 2 + 7, 51), offsets = []; let failed = false, closes = 0;
  const f = await fixture(t, { network: { chunkMs: 50, transferMs: 2000, retryBaseMs: 1 }, peer: async () => ({
    close: async () => { closes++; }, invoke: async (method, input) => {
      if (method.endsWith("inspect")) return { path: "/work/movie.mp4", title: "movie.mp4", kind: "video", mime: "video/mp4", size: bytes.length, version: "v" };
      offsets.push(input.offset);
      if (input.offset === CHUNK_BYTES && !failed) { failed = true; throw Error("network temporarily unavailable"); }
      return new Uint8Array(bytes.subarray(input.offset, input.offset + input.length));
    },
  }) });
  const result = await f.media.fetch({ path: "/work/movie.mp4", serverId: "remote" }, f.api);
  assert.deepEqual(await readFile(result.path), bytes);
  assert.deepEqual(offsets, [0, CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES * 2]); assert.equal(closes, 2);
});

test("chunk timeout retires its channel before retrying the same offset", async t => {
  let opens = 0, closes = 0, lateResolve; const offsets = [];
  const f = await fixture(t, { network: { chunkMs: 10, transferMs: 1000, retryBaseMs: 1 }, peer: async () => {
    const generation = ++opens;
    return { close: async () => { closes++; }, invoke: async (method, input) => {
      if (method.endsWith("inspect")) return { path: "/work/movie.mp4", title: "movie", kind: "video", mime: "video/mp4", size: 3, version: "v" };
      offsets.push(input.offset);
      if (generation === 1) return new Promise(resolve => { lateResolve = resolve; });
      assert.equal(closes, 1, "timed-out channel must close before retry starts"); return new Uint8Array([1,2,3]);
    } };
  } });
  const result = await f.media.fetch({ path: "/work/movie.mp4", serverId: "remote" }, f.api);
  assert.deepEqual([...await readFile(result.path)], [1,2,3]); assert.deepEqual(offsets, [0,0]);
  lateResolve(new Uint8Array([9,9,9])); assert.deepEqual([...await readFile(result.path)], [1,2,3]); assert.equal(closes, 2);
});

test("explicit mid-transfer cancel closes RPC, stops later chunks and cleans partial files", async t => {
  let release, closes = 0; const offsets = [], started = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, { network: { chunkMs: 100, transferMs: 1000, retryBaseMs: 1 }, peer: async () => ({ close: async () => { closes++; }, invoke: async (method,input) => {
    if (method.endsWith("inspect")) return { path: "/work/movie.mp4", title: "movie", kind: "video", mime: "video/mp4", size: CHUNK_BYTES * 3, version: "v" };
    offsets.push(input.offset); if (input.offset) { release(); return new Promise(() => {}); } return new Uint8Array(CHUNK_BYTES);
  } }) });
  const transfer = f.media.fetch({ path: "/work/movie.mp4", serverId: "remote", transferId: "cancel-me" }, f.api);
  const rejected = assert.rejects(transfer, /取消/); await started; f.media.cancel("cancel-me"); await rejected;
  await Promise.allSettled([...f.media.jobs.values()].map(job => job.promise));
  assert.deepEqual(offsets, [0,CHUNK_BYTES]); assert.deepEqual(await readdir(f.media.directory), []); assert.equal(closes,1);
  f.media.cancel("arrived-before-fetch"); await assert.rejects(f.media.fetch({ path:"/work/movie.mp4", serverId:"remote", transferId:"arrived-before-fetch" },f.api),/取消/);
});

test("same-source consumers share one transfer; cancelling one consumer preserves the other", async t => {
  let resolve, opens=0; const pending=new Promise(r=>{resolve=r;});
  const f=await fixture(t,{peer:async()=>{opens++;return {close:async()=>{},invoke:async(method)=>method.endsWith("inspect")?
    {path:"/work/shared.mp4",title:"shared",kind:"video",mime:"video/mp4",size:3,version:"v"}:pending};}});
  const target={path:"/work/shared.mp4",serverId:"remote"};
  const one=f.media.fetch({...target,transferId:"one"},f.api), two=f.media.fetch({...target,transferId:"two"},f.api);
  const rejected=assert.rejects(one,/取消/); f.media.cancel("one"); resolve(new Uint8Array([4,5,6]));
  await rejected; const result=await two; assert.equal(opens,1); assert.deepEqual([...await readFile(result.path)],[4,5,6]);
});

test("media transfer concurrency and queue admission stay bounded under a burst", async t => {
  let resolve, ready, active=0, maximum=0; const pending=new Promise(r=>{resolve=r;}), started=new Promise(r=>{ready=r;});
  const f=await fixture(t,{peer:async()=>{active++;maximum=Math.max(maximum,active);if(active===2)ready();return {close:async()=>{active--;},invoke:async(method,input)=>method.endsWith("inspect")?
    {path:input.path,title:"burst",kind:"video",mime:"video/mp4",size:3,version:"v"}:pending};}});
  const jobs=Array.from({length:19},(_,i)=>f.media.fetch({path:`/work/movie-${i}.mp4`,serverId:"remote",transferId:`burst-${i}`},f.api));
  const all=Promise.allSettled(jobs);await started;assert.equal(maximum,2);
  resolve(new Uint8Array([1,2,3]));const outcomes=await all;assert.equal(outcomes.filter(r=>r.status==="rejected").length,1);
  assert.match(outcomes.find(r=>r.status==="rejected").reason.message,/队列已满/);assert.equal(active,0);
});

test("transfer deadline cancels an unresponsive chunk and removes the unfinished cache",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let closes=0, ready;const started=new Promise(resolve=>{ready=resolve;});
  const f=await fixture(t,{network:{chunkMs:1000,transferMs:25,retryBaseMs:1},peer:async()=>({close:async()=>{closes++;},invoke:async method=>method.endsWith("inspect")?
    {path:"/work/timeout.mp4",title:"timeout",kind:"video",mime:"video/mp4",size:3,version:"v"}:new Promise(()=>{ready();})})});
  const rejected=assert.rejects(f.media.fetch({path:"/work/timeout.mp4",serverId:"remote"},f.api),/超时/);
  await started;t.mock.timers.tick(25);await rejected;
  await Promise.allSettled([...f.media.jobs.values()].map(job=>job.promise));assert.equal(closes,1);assert.deepEqual(await readdir(f.media.directory),[]);
});

test("cache capacity and TTL remove oldest files, manifests and orphans", async t => {
  const f = await fixture(t, { limits: { capacity: 8, ttl: 60_000 } });
  const source = join(f.root, "sample.txt"); await writeFile(source, "12345");
  const first = await f.media.fetch({ path: source, agentId: "agent" }, f.api);
  const second = await f.media.fetch({ path: source, agentId: "agent" }, f.api);
  await assert.rejects(stat(first.path)); assert.equal((await stat(second.path)).size, 5);
  await f.media.prune(Date.now() + 60_001);
  assert.deepEqual(await readdir(f.media.directory), []);
});

test("timeline discovery parses known media/attachment fields without fetching files", async t => {
  let fetches = 0;
  const f = await fixture(t, { peer: async () => { fetches++; throw Error("must not fetch"); }, rows: [
    { turnId: "t1", item: { type: "assistant_message", text: '```dsh-media\n{"path":"/work/output.png","title":"成图"}\n```\n```fanframe-media\n{"path":"/work/.ssh/id_rsa"}\n```' } },
    { turnId: "t2", item: { type: "plugin", kind: "fanframe-rich-message", data: { segments: [{ kind: "media", path: "/work/report.pdf", title: "报告" }] } } },
    { item: { type: "user_message", attachments: [{ path: "/work/notes.txt", name: "笔记" }] } },
    { item: { type: "tool_call", detail: { type: "write", filePath: "/work/created.txt" } } },
    { item: { type: "tool_call", output: { path: "/private/should-not-read.txt" } } },
  ] });
  const result = await f.media.list({ agentId: "other", serverId: "remote" }, f.api);
  assert.deepEqual(result.references.map(r => r.path), ["/work/output.png", "/work/report.pdf", "/work/notes.txt", "/work/created.txt"]);
  assert.equal(fetches, 0); assert.equal(f.releases(), 1);
  assert.ok(result.references.every(r => r.serverId === "remote"));
});

test("HTTP cached media supports full/HEAD/prefix/open/suffix ranges, blocks traversal and ungranted files", async t => {
  const f = await fixture(t); const source = join(f.root, "track.wav"); await writeFile(source, "0123456789");
  const file = await f.media.fetch({ path: source, agentId: "agent" }, f.api);
  for (const [range, status, body] of [[undefined, 200, "0123456789"], ["bytes=2-4", 206, "234"], ["bytes=7-", 206, "789"], ["bytes=-2", 206, "89"], ["bytes=8-99", 206, "89"]]) {
    const res = await fetch(file.localUrl, { headers: range ? { Range: range } : {} });
    assert.equal(res.status, status); assert.equal(res.headers.get("accept-ranges"), "bytes"); assert.equal(await res.text(), body);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  }
  const head = await fetch(file.localUrl, { method: "HEAD" }); assert.equal(head.headers.get("content-length"), "10"); assert.equal(await head.text(), "");
  for (const range of ["bytes=20-30", "bytes=4-2", "bytes=0-1,3-4", "bytes=-0", "junk"]) assert.equal((await fetch(file.localUrl, { headers: { Range: range } })).status, 416);
  assert.equal((await fetch(file.localUrl.replace(/\/[a-f0-9]{64}\//, "/" + "0".repeat(64) + "/"))).status, 404);
  assert.equal((await fetch(file.localUrl, { headers: { Origin: "https://evil.test" } })).status, 403);
  const rebound = await new Promise((resolve, reject) => get(file.localUrl, { headers: { Host: "evil.test" } }, res => { res.resume(); resolve(res.statusCode); }).on("error", reject));
  assert.equal(rebound, 403);
  assert.equal((await fetch(file.localUrl, { method: "POST" })).status, 405);
  await assert.rejects(f.media.endpoint(source), /明确获取/);
  await f.media.prune(Date.now() + 24 * 3600_000 + 1);
  assert.equal((await fetch(file.localUrl)).status, 404);
});

test("range parser handles zero-byte files and rejects unsafe integer ranges", () => {
  assert.deepEqual(parseRange(undefined, 0), { start: 0, end: -1 });
  assert.equal(parseRange("bytes=0-", 0), null);
  assert.equal(parseRange("bytes=99999999999999999999-", 10), null);
});

test("daemon transport accepts local bind addresses without sending local credentials off-host", () => {
  for (const bind of ["127.0.0.1:6767", "localhost:6767", "0.0.0.0:6767"]) assert.equal(localMediaEndpoint(bind), "ws://127.0.0.1:6767/ws");
  for (const bind of ["[::]:6767", "[::1]:6767"]) assert.equal(localMediaEndpoint(bind), "ws://[::1]:6767/ws");
  for (const bind of ["evil.test:6767", "192.168.1.10:6767", "127.0.0.1:0", "127.0.0.1:99999", undefined]) assert.throws(() => localMediaEndpoint(bind));
});

test("cache reload restores only valid manifests and rejects changed cached files", async t => {
  const f = await fixture(t); const source = join(f.root, "persist.txt"); await writeFile(source, "persisted");
  const fetched = await f.media.fetch({ path: source, agentId: "agent" }, f.api);
  await f.media.dispose();
  const restored = new WatchMedia(f.store, () => f.settings, f.remote, f.media.directory); f.services.push(restored);
  assert.equal((await restored.inspect({ path: fetched.path }, f.api)).size, 9);
  await writeFile(fetched.path, "tampered cache");
  await assert.rejects(restored.inspect({ path: fetched.path }, f.api), /缓存文件已改变/);
});

test("event identifiers bind host and agent; missing or mismatched event cannot grant a read", async t => {
  const f = await fixture(t); const path = join(f.root, "event.txt"); await writeFile(path, "event");
  const id = f.store.add({ agentId: "owner", agentTitle: "Owner", serverId: null, workspaceId: "workspace", workspaceName: null,
    provider: "codex", category: "completed", summary: "event" }, 20);
  assert.equal((await f.media.inspect({ path, eventId: id }, f.api)).size, 5);
  const event = f.store.state.events.find(e => e.id === id);
  event.detail = '```fanframe-media\n' + JSON.stringify({ path, title: "Event media" }) + '\n```';
  const listing = await f.media.list({ eventId: id }, f.api);
  assert.equal(listing.references[0].eventId, id); assert.equal(f.releases(), 0);
  await assert.rejects(f.media.inspect({ path, eventId: id, agentId: "other" }, f.api), /对话不匹配/);
  await assert.rejects(f.media.inspect({ path, eventId: id, serverId: "remote" }, f.api), /主机不匹配/);
  await assert.rejects(f.media.inspect({ path, eventId: "missing" }, f.api), /事件不存在/);
});

test("HTTP media endpoint supports ?download=1 attachment headers with safe filename encoding and preserves security checks", async t => {
  assert.equal(sanitizeDownloadFileName("..\\..\\evil\r\n\"测试 报告?.pdf"), "evil_测试 报告_.pdf");
  assert.equal(sanitizeDownloadFileName("   ...   ", "fallback.bin"), "fallback.bin");
  const header = buildContentDisposition("attachment", "演示 音频\r\n\"clip.wav");
  assert.match(header, /^attachment; filename="[^"\r\n]+"; filename\*=UTF-8''/);
  assert.doesNotMatch(header, /[\r\n]/);

  const f = await fixture(t);
  const wav = join(f.root, "中文 音频.wav"); await writeFile(wav, "WAVE_DATA");
  const png = join(f.root, "photo.png"); await writeFile(png, "PNG_DATA");
  const zip = join(f.root, "archive.zip"); await writeFile(zip, "ZIP_DATA");
  const fetchedWav = await f.media.fetch({ path: wav, agentId: "agent" }, f.api);
  const fetchedPng = await f.media.fetch({ path: png, agentId: "agent" }, f.api);
  const fetchedZip = await f.media.fetch({ path: zip, agentId: "agent" }, f.api);

  // Default preview stays inline for audio/image, attachment for generic file.
  const inlineWav = await fetch(fetchedWav.localUrl);
  assert.equal(inlineWav.status, 200);
  assert.match(inlineWav.headers.get("content-disposition") ?? "", /^inline; filename=/);
  const defaultZip = await fetch(fetchedZip.localUrl);
  assert.equal(defaultZip.status, 200);
  assert.match(defaultZip.headers.get("content-disposition") ?? "", /^attachment; filename="archive\.zip"; filename\*=UTF-8''archive\.zip$/);

  // Explicit ?download=1 forces attachment for audio and image too with RFC 5987 UTF-8 filename.
  const dlWav = await fetch(`${fetchedWav.localUrl}?download=1`);
  assert.equal(dlWav.status, 200);
  assert.equal(await dlWav.text(), "WAVE_DATA");
  assert.equal(dlWav.headers.get("x-content-type-options"), "nosniff");
  assert.equal(dlWav.headers.get("cache-control"), "no-store");
  assert.match(
    dlWav.headers.get("content-disposition") ?? "",
    /^attachment; filename="[^"]+\.wav"; filename\*=UTF-8''%E4%B8%AD%E6%96%87%20%E9%9F%B3%E9%A2%91\.wav$/,
  );

  const dlPng = await fetch(`${fetchedPng.localUrl}?download=true`);
  assert.equal(dlPng.status, 200);
  assert.equal(await dlPng.text(), "PNG_DATA");
  assert.match(dlPng.headers.get("content-disposition") ?? "", /^attachment; filename="photo\.png"; filename\*=UTF-8''photo\.png$/);

  // Security boundaries still hold when ?download=1 is passed.
  assert.equal((await fetch(`${fetchedPng.localUrl.replace(/\/[a-f0-9]{64}\//, "/" + "0".repeat(64) + "/")}?download=1`)).status, 404);
  assert.equal((await fetch(`${fetchedPng.localUrl}?download=1`, { headers: { Origin: "https://evil.test" } })).status, 403);
  assert.equal((await fetch(`${fetchedPng.localUrl}?download=1`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
});

test("missing optional peer transport does not affect local media", async t => {
  const f = await fixture(t, { peer: null });
  const path = join(f.root, "portable.txt");
  await writeFile(path, "local");
  await assert.rejects(f.media.fetch({ path, agentId: "peer-agent", serverId: "srv_remote_peer" }, f.api), /跨主机媒体不可用/);
  const result = await f.media.fetch({ path, agentId: "agent" }, f.api);
  assert.equal(await readFile(result.path, "utf8"), "local");
});
