import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export class ProjectImports {
  constructor(storage) { this.root = join(storage, "workspaces"); this.pending = new Map(); }
  async begin(name) {
    if (typeof name !== "string" || !name.trim() || name.length > 100) throw new Error("Invalid project name.");
    const safe = name.trim().replace(/[^\p{L}\p{N}_.-]/gu, "-").replace(/^\.+/, "") || "project";
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const path = await mkdtemp(join(this.root, `${safe}-`));
    const importId = randomUUID();
    this.pending.set(importId, { path, bytes: 0, files: new Set() });
    return { importId };
  }
  async file(importId, path, content) {
    const entry = this.pending.get(importId);
    if (!entry) throw new Error("Import not found.");
    if (typeof path !== "string" || path.length > 1024 || path.includes("\\") || path.includes("\0") || path.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid relative file path.");
    if (typeof content !== "string" || content.length > 1398104 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content)) throw new Error("Invalid file content (maximum 1 MiB per file).");
    const buffer = Buffer.from(content, "base64");
    if (buffer.length > 1024 * 1024 || entry.bytes + buffer.length > 64 * 1024 * 1024 || entry.files.size >= 1000) throw new Error("Import limit exceeded (1 MiB per file, 64 MiB total, 1000 files).");
    if (entry.files.has(path)) throw new Error("Duplicate file path.");
    const parts = path.split("/");
    await mkdir(join(entry.path, ...parts.slice(0, -1)), { recursive: true, mode: 0o700 });
    await writeFile(join(entry.path, ...parts), buffer, { flag: "wx", mode: 0o600 });
    entry.bytes += buffer.length; entry.files.add(path);
    return { files: entry.files.size, bytes: entry.bytes };
  }
  async finish(importId) {
    const entry = this.pending.get(importId);
    if (!entry || !entry.files.size) throw new Error("Import is empty or missing.");
    const path = await realpath(entry.path);
    this.pending.delete(importId);
    return path;
  }
  async cancel(importId) {
    const entry = this.pending.get(importId);
    if (!entry) return;
    this.pending.delete(importId);
    await rm(entry.path, { recursive: true, force: true });
  }
  async dispose() { await Promise.all([...this.pending.keys()].map(id => this.cancel(id))); }
}
