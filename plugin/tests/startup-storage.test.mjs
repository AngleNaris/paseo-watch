import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
const { Store } = await import("../server/store.ts");
const { WatchMedia } = await import("../server/media.ts");
const { openPeerMedia } = await import("../server/peer-rpc.ts");
const { resolvePaseoHome } = await import("../server/paseo-home.ts");
const { WatchSettingsSchema } = await import("../shared/contracts.ts");

test("store, media and peer RPC share the trimmed native Paseo home", async t => {
  const tmp = fs.mkdtempSync(join(tmpdir(), "watch-home-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const oldHome = process.env.PASEO_HOME, oldId = process.env.PASEO_PLUGIN_ID;
  t.after(() => {
    if (oldHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = oldHome;
    if (oldId === undefined) delete process.env.PASEO_PLUGIN_ID; else process.env.PASEO_PLUGIN_ID = oldId;
  });
  process.env.PASEO_HOME = "   ";
  assert.equal(resolvePaseoHome(), resolve(homedir(), ".paseo"));
  process.env.PASEO_HOME = "  " + tmp + "  ";
  process.env.PASEO_PLUGIN_ID = "home-test";
  const store = new Store();
  const settings = WatchSettingsSchema.parse({});
  store.botStatus(settings, { botWorkspaceId: "fixture" });
  assert.equal(JSON.parse(fs.readFileSync(join(tmp, "plugin-data", "home-test", "state.json"), "utf8")).botWorkspaceId, "fixture");
  const media = new WatchMedia(store, () => settings, {});
  t.after(async () => { await media.dispose(); store.dispose(); });
  assert.equal(media.directory, join(tmp, "paseo-watch-bot", "media-cache"));
  fs.writeFileSync(join(tmp, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:12345" }));
  fs.writeFileSync(join(tmp, "local-credential"), "fixture-only");
  class FakeSocket { constructor(url) { assert.match(String(url), /127[.]0[.]0[.]1:12345/); throw Error("fixture socket reached"); } }
  await assert.rejects(openPeerMedia("peer", { WebSocketImpl: FakeSocket }), /fixture socket reached/);
  assert.equal(resolvePaseoHome("  ./override  "), resolve("override"));
});

test("temporary cleanup never replaces the persistence error; read failures remain distinguishable", t => {
  const tmp = fs.mkdtempSync(join(tmpdir(), "watch-storage-")), path = join(tmp, "state.json");
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.writeFileSync(path, "invalid json");
  const store = new Store(path);
  t.after(() => store.dispose());
  assert.match(store.storageError, /读取失败/);
  const write = fs.writeFileSync, rm = fs.rmSync;
  try {
    fs.writeFileSync = () => { throw Error("disk write denied"); };
    fs.rmSync = () => { throw Error("cleanup denied"); };
    syncBuiltinESMExports();
    assert.throws(() => store.saveDispatchPool([]), err => {
      assert.match(err.message, /设置未保存.*disk write denied/);
      assert.equal(err.cause.message, "disk write denied");
      return true;
    });
    assert.match(store.storageError, /disk write denied/);
  } finally {
    fs.writeFileSync = write;
    fs.rmSync = rm;
    syncBuiltinESMExports();
  }
});
