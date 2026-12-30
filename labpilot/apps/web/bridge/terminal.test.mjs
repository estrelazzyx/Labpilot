import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createTerminal } from "./terminal.mjs";

async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for terminal output");
    await delay(20);
  }
}

test("real PTY supports tty detection, resize, interactive input, interrupt and exit", async () => {
  const previous = process.env.SHELL;
  process.env.SHELL = "/bin/sh";
  let output = "";
  const events = [];
  const terminal = createTerminal({ cwd: "/tmp", onEvent: event => {
    events.push(event);
    if (event.type === "terminal_output") output += Buffer.from(event.data, "base64").toString("utf8");
  } });
  try {
    await terminal.handle({ type: "terminal_open", cols: 81, rows: 25 });
    await terminal.handle({ type: "terminal_input", data: "test -t 0 && printf 'TTY_%s\\n' OK; pwd\n" });
    await until(() => output.includes("TTY_OK") && /\r?\n\/(private\/)?tmp\r?\n/.test(output));
    await terminal.handle({ type: "terminal_resize", cols: 93, rows: 31 });
    await terminal.handle({ type: "terminal_input", data: "stty size\n" });
    await until(() => output.includes("31 93"));
    await terminal.handle({ type: "terminal_input", data: "read answer; printf 'ANSWER_%s\\n' \"$answer\"\n" });
    await terminal.handle({ type: "terminal_input", data: "hello\n" });
    await until(() => output.includes("ANSWER_hello"));
    await terminal.handle({ type: "terminal_input", data: "sleep 30\n" });
    await delay(100);
    await terminal.handle({ type: "terminal_input", data: "\u0003" });
    await terminal.handle({ type: "terminal_input", data: "printf 'AFTER_%s\\n' INTERRUPT\n" });
    await until(() => output.includes("AFTER_INTERRUPT"));
    await terminal.handle({ type: "terminal_input", data: "exit 7\n" });
    await until(() => events.some(event => event.type === "terminal_exit"));
    assert.equal(events.find(event => event.type === "terminal_exit").code, 7, JSON.stringify(events.filter(event => event.type !== "terminal_output")));
  } finally {
    await terminal.dispose();
    if (previous === undefined) delete process.env.SHELL; else process.env.SHELL = previous;
  }
});

test("validates control input and closes idempotently", async () => {
  const terminal = createTerminal({ cwd: "/tmp", onEvent() {} });
  try {
    await assert.rejects(terminal.handle({ type: "terminal_open", cols: -1 }), /size/);
    await assert.rejects(terminal.handle({ type: "terminal_input", data: "x" }), /Open a terminal/);
    await terminal.handle({ type: "terminal_open" });
    await assert.rejects(terminal.handle({ type: "terminal_open" }), /already open/);
    await assert.rejects(terminal.handle({ type: "terminal_input", data: "x".repeat(16385) }), /16 KiB/);
    await assert.rejects(terminal.handle({ type: "terminal_resize", cols: 10.5, rows: 10 }), /size/);
    await terminal.handle({ type: "terminal_close" });
    await terminal.handle({ type: "terminal_close" });
  } finally { await terminal.dispose(); }
  await assert.rejects(terminal.handle({ type: "terminal_open" }), /closed/);
});

test("disposing closes a foreground process and shell", async () => {
  let output = "";
  const terminal = createTerminal({ cwd: "/tmp", onEvent: event => {
    if (event.type === "terminal_output") output += Buffer.from(event.data, "base64").toString("utf8");
  } });
  try {
    await terminal.handle({ type: "terminal_open" });
    await terminal.handle({ type: "terminal_input", data: "sh -c 'printf \"CHILD_PID=%s\\n\" \"$$\"; exec sleep 30'\n" });
    await until(() => /CHILD_PID=(\d+)/.test(output));
    const pid = Number(output.match(/CHILD_PID=(\d+)/)[1]);
    await terminal.dispose();
    await until(() => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; } });
  } finally { await terminal.dispose(); }
});

test("missing Python reports an actionable failure without an unhandled error", async () => {
  const previous = process.env.LABPILOT_PYTHON;
  process.env.LABPILOT_PYTHON = "/nonexistent/labpilot-python";
  const terminal = createTerminal({ cwd: "/tmp", onEvent() {} });
  try {
    await assert.rejects(terminal.handle({ type: "terminal_open" }), /Install Python 3/);
  } finally {
    await terminal.dispose();
    if (previous === undefined) delete process.env.LABPILOT_PYTHON; else process.env.LABPILOT_PYTHON = previous;
  }
});
