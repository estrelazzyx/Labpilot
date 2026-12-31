import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("./terminal-helper.py", import.meta.url));

function dimensions(command) {
  const cols = command.cols ?? 80;
  const rows = command.rows ?? 24;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || cols > 500 || rows < 2 || rows > 300) {
    throw new Error("Terminal size must be 2–500 columns and 2–300 rows.");
  }
  return { cols, rows };
}

/** One terminal owned by an authenticated connection. The caller checks authorization. */
export function createTerminal({ cwd, desktop = false, onEvent }) {
  let current;
  let disposed = false;

  async function close() {
    const session = current;
    if (!session) return;
    session.child.stdin.end();
    const timer = setTimeout(() => session.child.kill("SIGTERM"), 500);
    const force = setTimeout(() => session.child.kill("SIGKILL"), 2000);
    try { await session.done; } finally { clearTimeout(timer); clearTimeout(force); }
  }

  return {
    async handle(command) {
      if (disposed) throw new Error("Terminal connection is closed.");
      if (command.type === "terminal_close") {
        await close();
        return { closed: true };
      }
      if (command.type === "terminal_open") {
        if (current) throw new Error("A terminal is already open.");
        const size = dimensions(command);
        if (process.platform !== "darwin" && process.platform !== "linux") {
          throw new Error("Interactive terminals require macOS or Linux and Python 3.");
        }
        const env = desktop ? Object.fromEntries(["HOME", "TMPDIR", "PATH", "LANG"]
          .flatMap(name => process.env[name] ? [[name, process.env[name]]] : [])) : { ...process.env };
        // Do not hand the bridge's bearer credential to shell subprocesses.
        delete env.LABPILOT_AUTH_TOKEN;
        delete env.LABPILOT_API_TOKEN;
        delete env.LABPILOT_PERMISSION_FILE;
        // Isolated Python ignores PYTHONDONTWRITEBYTECODE. Keep the signed app bundle read-only.
        const child = spawn(process.env.LABPILOT_PYTHON ?? "python3", ["-I", "-B", "-u", helper, String(size.cols), String(size.rows)], {
          cwd, env, stdio: ["pipe", "pipe", "pipe"],
        });
        let resolveDone;
        let resolveOpen;
        let rejectOpen;
        const session = { child, done: new Promise(resolve => { resolveDone = resolve; }) };
        current = session;
        const opened = new Promise((resolve, reject) => { resolveOpen = resolve; rejectOpen = reject; });
        let buffer = "";
        let stderr = "";
        let exited = false;
        const fail = message => {
          rejectOpen(new Error(message));
          onEvent({ type: "terminal_error", message });
        };
        const timer = setTimeout(() => {
          fail("Python terminal startup timed out.");
          void close();
        }, 5000);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", chunk => {
          buffer += chunk;
          if (buffer.length > 131072) {
            fail("Terminal output frame exceeded its limit.");
            void close();
            return;
          }
          let newline;
          while ((newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            try {
              const event = JSON.parse(line);
              if (event.type === "terminal_opened") { clearTimeout(timer); resolveOpen(size); }
              if (event.type === "terminal_exit") exited = true;
              if (event.type === "terminal_error") rejectOpen(new Error(event.message));
              onEvent(event);
            } catch {
              fail("Python terminal returned invalid data.");
              void close();
            }
          }
        });
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
        child.stdin.on("error", error => { if (error.code !== "EPIPE") fail(error.message); });
        child.on("error", error => {
          fail(error.code === "ENOENT" ? "Python 3 or the project directory is unavailable. Install Python 3 or set LABPILOT_PYTHON to its executable path." : `Cannot start terminal: ${error.message}`);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          rejectOpen(new Error(stderr.trim() || "Terminal stopped before opening."));
          if (!exited) onEvent({ type: "terminal_exit", code, signal });
          if (current === session) current = undefined;
          resolveDone();
        });
        return await opened;
      }
      if (!current) throw new Error("Open a terminal first.");
      let payload;
      if (command.type === "terminal_input") {
        if (typeof command.data !== "string" || Buffer.byteLength(command.data) > 16384) {
          throw new Error("Terminal input must be text of at most 16 KiB per message.");
        }
        payload = { type: command.type, data: command.data };
      } else if (command.type === "terminal_resize") {
        payload = { type: command.type, ...dimensions(command) };
      } else {
        throw new Error("Unsupported terminal command.");
      }
      if (current.child.stdin.destroyed || current.child.stdin.writableEnded) throw new Error("Terminal is closing.");
      if (current.child.stdin.writableLength > 262144) throw new Error("Terminal input is busy. Wait before sending more input.");
      current.child.stdin.write(`${JSON.stringify(payload)}\n`);
      return { accepted: true };
    },
    async dispose() {
      disposed = true;
      await close();
    },
  };
}
