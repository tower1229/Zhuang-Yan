import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./helpers/runtime-fixture.mjs";
import { workspace, bounded } from "../dist/src/storage/lifecycle_records.js";
import { buildWorkspaceScopeKey } from "../dist/src/storage/keyed_store_adapter.js";
import { MAX_COMMITTED_EVENTS } from "../dist/src/storage/effect_history.js";

test("a persistent snapshot has its own pointer, no TTL, no USER and no old history", async t => {
  const { boot, stores, file } = fixture(t);
  const app = boot();
  fs.writeFileSync(file("MEMORY.md"), "NEVER_LOAD");
  const record = await app.initialize();
  const snapshot = await app.lifecycle.records.snapshots.read(record);
  assert.match(snapshot.profile_text, /Maya/);
  assert.equal(snapshot.soul_text, fs.readFileSync(file("SOUL.md"), "utf8"));
  assert.equal(snapshot.memory_text, "");
  assert.equal(record.projection_recovery.plan, undefined);
  const all = await stores.lifecycleStore.entries();
  assert.equal(all.length, 2);
  assert.equal(all.some(e => e.expiresAt), false);
  assert.doesNotMatch(JSON.stringify(all), /PRIVATE_|NEVER_LOAD/);
  assert.equal(await app.lifecycle.records.get(record.workspace_key).then(r => r.revision), 1);
  assert.throws(() => bounded("x".repeat(1024 * 1024)));
  const invalid = { ...record, snapshot_key: "snapshot:foreign" };
  await assert.rejects(app.lifecycle.records.snapshots.read(invalid));
});

for (const failure of ["stage", "readback", "authority"]) {
  test(`a failed ${failure} never replaces the previous snapshot or consumes the sample`, async t => {
    const { boot, stores: { lifecycleStore: store }, file } = fixture(t);
    const app = boot();
    const good = await app.initialize();
    const soul = fs.readFileSync(file("SOUL.md"));
    const old = await app.lifecycle.records.snapshots.read(good);
    await app.interview({ init: "init --rebuild --city CN/Wuxi" });
    await app.generate();
    const item = await app.review();
    const original = store.compareAndApply;
    const lookup = store.lookup;
    store.compareAndApply = async (key, ...args) => {
      if ((failure === "stage" && key.startsWith("snapshot:")) ||
          (failure === "authority" && key === good.workspace_key)) throw new Error("disk full");
      return original(key, ...args);
    };
    store.lookup = async key => failure === "readback" && key.startsWith("snapshot:") && key !== good.snapshot_key
      ? undefined : lookup(key);
    assert.equal((await app.apply(item)).ok, false);
    assert.deepEqual(await app.record(), good);
    assert.deepEqual(await app.lifecycle.records.snapshots.read(good), old);
    assert.deepEqual(fs.readFileSync(file("SOUL.md")), soul);
    store.compareAndApply = original;
    store.lookup = lookup;
    const owned = await store.entriesInKeyRange({ keyStartInclusive: "snapshot:", keyEndExclusive: "snapshot;", limit: 4 });
    assert.deepEqual(owned.map(row => row.key), [good.snapshot_key]);
    assert.equal((await app.apply(await app.review())).revision, 2);
    assert.equal(app.calls.length, 4);
    assert.equal(await lookup(good.snapshot_key), undefined);
  });
}

test("an uncertain successful CAS is recognized by exact value, an unrelated write is never rebased", async t => {
  const { boot, stores: { lifecycleStore: store } } = fixture(t);
  const app = boot();
  const original = store.compareAndApply;
  store.compareAndApply = async (...args) => {
    const result = await original(...args);
    if (args[0].startsWith("persona:")) throw new Error("response lost");
    return result;
  };
  const good = await app.initialize();
  const current = { ...good, revision: 3 };
  await store.register(good.workspace_key, current);
  await assert.rejects(app.lifecycle.records.save(good, { ...good, revision: 2 }, () => {}), /Stale/);
  assert.deepEqual(await app.record(), current);
});

test("alias and agent routing stay separate, including native Windows case", t => {
  const { workspaceDir, file } = fixture(t);
  const normal = workspace(workspaceDir, "test");
  assert.deepEqual(normal, workspace(fs.realpathSync.native(workspaceDir), "test"));
  assert.equal(workspace(file("."), "test").key, normal.key);
  assert.notEqual(workspace(workspaceDir, "other").key, normal.key);
  assert.throws(() => workspace(workspaceDir, " "));
  assert.throws(() => workspace("relative", "main"));
  assert.equal(buildWorkspaceScopeKey(workspaceDir.toUpperCase(), "test", "win32"),
    buildWorkspaceScopeKey(workspaceDir, "test", "win32"));
});

test("a linked parent is rejected even when the final directory has the same file identity", t => {
  const { file } = fixture(t);
  fs.mkdirSync(file("physical/child"), { recursive: true });
  fs.symlinkSync(file("physical"), file("link"), "junction");
  const linked = file("link/child");
  assert.equal(fs.realpathSync.native(linked), fs.realpathSync.native(file("physical/child")));
  assert.throws(() => workspace(file("link"), "main"), /Unverified workspace/);
  assert.throws(() => workspace(linked, "main"), /Workspace link/);
});

test("a different physical directory cannot stand in for the requested workspace", t => {
  const first = fixture(t);
  const second = fixture(t);
  const other = fs.realpathSync.native(second.workspaceDir);
  t.mock.method(fs.realpathSync, "native", () => other);
  assert.throws(() => workspace(first.workspaceDir, "main"), /Workspace link/);
});

test("overlapping plugin lifetimes serialize work in the same directory, a retired queued writer fails", async t => {
  const { boot } = fixture(t);
  const first = boot();
  const second = boot({ context: { sessionId: "second" } });
  let active = 0;
  let peak = 0;
  const jobs = Array.from({ length: 20 }, (_, i) => {
    const app = i % 2 ? first : second;
    return app.lifecycle.records.run(app.scope.ws, app.scope.guard, async () => {
      peak = Math.max(++active, peak);
      await new Promise(resolve => setImmediate(resolve));
      active--;
    });
  });
  await Promise.all(jobs);
  assert.equal(peak, 1);
  const late = first.lifecycle.records.run(first.scope.ws, first.scope.guard, async () => assert.fail("retired writer"));
  first.dispose();
  await assert.rejects(late, /disposed/);
});

test("ownership is checked over bounded exclusive pages without a full scan, including the last page", async t => {
  const { boot, stores: { lifecycleStore: store }, workspaceDir } = fixture(t);
  const initial = boot();
  const record = await initial.initialize();
  const keys = [];
  for (let i = 0; i < 40; ++i) {
    const dir = path.join(workspaceDir, "unrelated-" + i);
    const key = buildWorkspaceScopeKey(dir, "other");
    keys.push(key);
    await store.register(key, { ...record, workspace_key: key, agent_id: "other", workspace_dir: dir });
  }
  for (let i = 0; i < 500; ++i) await store.register("snapshot:" + i, {});
  store.entries = () => assert.fail("no full scans");
  const calls = [];
  const scan = store.entriesInKeyRange;
  store.entriesInKeyRange = async range => {
    calls.push(range);
    const page = await scan(range);
    assert.ok(page.every(e => e.key.startsWith("persona:")));
    return page;
  };
  const app = boot();
  const verify = a => a.lifecycle.records.run(a.scope.ws, a.scope.guard, async () => true);
  assert.equal(await verify(app), true);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(r => r.exclusiveStart), [false, true, true, true]);
  assert.ok(calls.every(r => r.limit === 12 && r.keyEndExclusive === "persona;"));
  assert.equal(await verify(app), true);
  assert.equal(calls.length, 4);
  let agent, key;
  for (let i = 0; i < 10000; i++) {
    agent = "other-" + i;
    key = buildWorkspaceScopeKey(workspaceDir, agent);
    if (key > keys.sort().at(-1)) break;
  }
  await store.register(key, { ...record, workspace_key: key, agent_id: agent });
  await assert.rejects(verify(boot()), /Conflicting/);
  assert.equal(calls.length, 8);
  store.entriesInKeyRange = async range => {
    if (range.exclusiveStart) throw new Error("page failed");
    return scan(range);
  };
  await assert.rejects(verify(boot()), /page failed/);
  delete store.entriesInKeyRange;
  const without = boot();
  await assert.rejects(verify(without), /ownership/);
  assert.deepEqual(await without.record(), record);
});

test("history stays bounded without allowing an evicted event, including opaque object key names", async t => {
  const { boot } = fixture(t);
  const app = boot();
  const record = await app.initialize();
  const history = app.lifecycle.records.history;
  const size = MAX_COMMITTED_EVENTS + 30;
  for (let revision = 1; revision <= size; revision++) {
    const id = revision === 1 ? "__proto__" : "event-" + revision;
    record.committed_events = await history.append(record, { transition_event_id: id, revision });
    assert.ok(Object.hasOwn(record.committed_events, id));
  }
  assert.equal(Object.keys(record.committed_events).length, MAX_COMMITTED_EVENTS);
  assert.equal((await history.find(record, "__proto__")).revision, 1);
  assert.equal((await history.find(record, "event-2")).revision, 2);
  assert.equal((await history.find(record, "event-" + size)).revision, size);
  assert.equal(await history.find(record, "not-recorded"), undefined);
});

test("malformed retained keys cannot become an empty or newly owned workspace", async t => {
  const { boot, stores: { lifecycleStore: store } } = fixture(t);
  const app = boot();
  await store.register(app.scope.ws.key, { profile_text: "x", soul_text: "y", memory_text: "" });
  await assert.rejects(app.record(), /Invalid retained/);
  const result = await app.cmd("status");
  assert.doesNotMatch(result, /"revision":0/);
  assert.equal(app.calls.length, 0);
});

test("a committed receipt retires a stale draft when deleting its interview was interrupted", async t => {
  const f = fixture(t);
  const app = f.boot();
  await app.interview();
  await app.generate();
  const item = await app.review();
  const store = f.stores.interviewStore;
  const cas = store.compareAndApply;
  store.compareAndApply = (key, comparison, intent) => {
    if (intent.action === "delete") throw new Error("disk full");
    return cas(key, comparison, intent);
  };
  assert.equal((await app.apply(item)).synchronized, true);
  store.compareAndApply = cas;
  const resumed = f.boot();
  assert.equal(await resumed.session(), undefined);
  assert.equal((await resumed.record()).revision, 1);
  assert.equal(resumed.calls.length, 0);
});
