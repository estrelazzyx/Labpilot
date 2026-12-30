import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProjectImports } from "./project-imports.mjs";

test("imports nested binary files into an isolated managed project", async () => {
  const root = await mkdtemp(join(tmpdir(), "project-import-test-"));
  try {
    const imports = new ProjectImports(root);
    const { importId } = await imports.begin("demo");
    const bytes = Buffer.from([0, 255, 10, 123]);
    await imports.file(importId, "src/file.bin", bytes.toString("base64"));
    const project = await imports.finish(importId);
    assert.deepEqual(await readFile(join(project, "src/file.bin")), bytes);
    await imports.dispose();
    assert.deepEqual(await readFile(join(project, "src/file.bin")), bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects traversal, malformed data, duplicate paths and oversized files", async () => {
  const root = await mkdtemp(join(tmpdir(), "project-import-test-"));
  try {
    const imports = new ProjectImports(root);
    const { importId } = await imports.begin("demo");
    for (const path of ["../escape", "/absolute", "a/../../escape", "a\\b", "a//b", "a/./b"]) {
      await assert.rejects(imports.file(importId, path, "eA=="), /relative/);
    }
    await assert.rejects(imports.file(importId, "bad", "$$$"), /content/);
    await assert.rejects(imports.file(importId, "large", Buffer.alloc(1024 * 1024 + 1).toString("base64")), /limit|maximum/);
    await imports.file(importId, "ok", "eA==");
    await assert.rejects(imports.file(importId, "ok", "eQ=="), /Duplicate/);
    await imports.cancel(importId);
    await assert.rejects(imports.finish(importId), /missing/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
