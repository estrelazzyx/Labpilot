import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { KnowledgeStore } from "./knowledge.mjs";
import { decodeKnowledgeQuestion, stripUnknownCitations } from "../src/agent/knowledge-wire.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "labpilot-knowledge-"));
  const store = new KnowledgeStore(dir);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  return { dir, store };
}

test("persists explicit documents and returns searchable Chinese and English line excerpts", async t => {
  const { store, dir } = await fixture(t);
  const { id } = store.create("/project-a", "Notes");
  const content = "# 灯塔\r\n\r\n青铜灯塔采用潮汐储能。\r\n\r\n# Notes\r\nAmber beacon uses turbine storage.\r\n";
  const imported = store.import("/project-a", id, "notes.md", content);
  assert.equal(imported.duplicate, false);
  assert.equal(store.import("/project-a", id, "notes.md", content).id, imported.id);
  assert.equal(store.documents("/project-a", id).length, 1);
  const again = new KnowledgeStore(dir);
  try {
    const source = again.search("/project-a", id, "青铜灯塔用了什么储能？")[0];
    assert.equal(source.name, "notes.md");
    assert.equal(source.from, 1);
    assert.ok(source.to >= 3);
    assert.match(source.excerpt, /潮汐储能/);
    assert.equal(again.search("/project-a", id, "Amber beacon")[0].version, source.version);
    const question = "How does the amber beacon work?";
    assert.equal(decodeKnowledgeQuestion(again.prepareQuestion("/project-a", id, question)).question, question);
    assert.equal(again.prepareQuestion("/project-a", id, "unmatchedzz"), undefined);
  } finally {
    again.close();
  }
  if (process.platform !== "win32") assert.equal((await stat(join(dir, "knowledge", "index.sqlite"))).mode & 0o777, 0o600);
});

test("rejects cross-project access and searches only the named library", async t => {
  const { store } = await fixture(t);
  const a = store.create("/a", "Library");
  const b = store.create("/b", "Library");
  const other = store.create("/a", "Other");
  store.import("/a", a.id, "first.txt", "beacon amber");
  store.import("/a", other.id, "other.txt", "beacon blue");
  store.import("/b", b.id, "another.txt", "beacon bronze");
  assert.deepEqual(store.list("/b").map(library => library.id), [b.id]);
  assert.throws(() => store.search("/b", a.id, "beacon"), /未找到/);
  assert.throws(() => store.import("/b", a.id, "wrong.txt", "beacon"), /未找到/);
  assert.throws(() => store.documents("/b", a.id), /未找到/);
  assert.deepEqual(store.search("/a", a.id, "beacon").map(source => source.name), ["first.txt"]);
  assert.equal(store.prepareQuestion("/a", a.id, "bronze"), undefined);
});

test("blocks unsuited files and credential patterns before storing content", async t => {
  const { store } = await fixture(t);
  const { id } = store.create("/a", "Library");
  assert.throws(() => store.import("/a", id, "../notes.md", "visible"), /选择/);
  assert.throws(() => store.import("/a", id, "secrets.txt", "visible"), /选择/);
  assert.throws(() => store.import("/a", id, "sample.txt", "ACCESS_TOKEN=mock-secret-value"), /疑似/);
  assert.throws(() => store.import("/a", id, "sample.txt", "\u0000data"), /UTF-8/);
  assert.throws(() => store.import("/a", id, "blank.txt", "..."), /没有可检索/);
  assert.deepEqual(store.documents("/a", id), []);
  assert.equal(stripUnknownCitations("good [1] invalid [0] [12]", 1), "good [1] invalid  ");
});
