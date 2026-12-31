import { readFile } from "node:fs/promises";

export class DesktopLocalStore {
  constructor(path, write, limit) {
    this.path = path;
    this.write = write;
    this.limit = limit;
    this.queue = Promise.resolve();
  }

  async read() {
    try {
      const values = JSON.parse(await readFile(this.path, "utf8"));
      if (!Array.isArray(values)) throw new Error("Invalid local workspace storage.");
      return values;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  async list() {
    await this.queue;
    return this.read();
  }

  update(key, value, beforeWrite, previousKey = key) {
    const operation = this.queue.then(async () => {
      const saved = await this.read();
      if (beforeWrite) await beforeWrite(saved.find(item => item.key === key)?.value);
      const values = saved.filter(item => item.key !== key && item.key !== previousKey);
      if (value !== null) values.push({ key, value });
      await this.write(this.path, values.slice(-this.limit), 0o600);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}
