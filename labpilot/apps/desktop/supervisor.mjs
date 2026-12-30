import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { verifyServices } from "./verify-services.mjs";

const resources = dirname(fileURLToPath(import.meta.url));
const python = join(resources, "python/bin/python3");
const root = process.argv[2];
const fixture = process.argv[3] === "--verify";
const onboarding = fixture ? await readFile(join(root, "onboarding"), "utf8").then(value => value.trim()).catch(error => {
  if (error.code === "ENOENT") return "";
  throw error;
}) : "";
const children = new Set();
const lifetime = new AbortController();

function stop() {
  if (lifetime.signal.aborted) return;
  lifetime.abort();
  const roots = [...children].map(child => child.pid).filter(Boolean);
  const groups = new Set(roots);
  try {
    const rows = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 400 })
      .trim().split("\n").map(line => line.trim().split(/\s+/).map(Number));
    const descendants = new Set(roots);
    for (let size = 0; size !== descendants.size;) {
      size = descendants.size;
      for (const [pid, parent, group] of rows) {
        if (!descendants.has(parent)) continue;
        descendants.add(pid);
        if (group > 1) groups.add(group);
      }
    }
  } catch { /* Terminate the direct service groups if process enumeration fails. */ }
  for (const group of groups) signalGroup(group, "SIGTERM");
  if (groups.size) setTimeout(() => {
    for (const group of groups) signalGroup(group, "SIGKILL");
  }, 1800);
  process.stdin.pause();
}

function signalGroup(group, signal) {
  try { process.kill(-group, signal); } catch (error) {
    if (error.code !== "ESRCH") process.stderr.write("Unable to stop a service process group.\n");
  }
}

process.stdin.on("end", stop);
process.stdin.resume();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

function launch(name, executable, args, cwd, environment, marker) {
  const child = spawn(executable, args, {
    cwd, env: environment, stdio: ["ignore", "pipe", "inherit"], detached: true,
  });
  children.add(child);
  const output = createInterface({ input: child.stdout });
  child.on("exit", () => {
    if (!lifetime.signal.aborted) {
      process.stdout.write(JSON.stringify({ failed: name }) + "\n");
      stop();
    }
    children.delete(child);
  });
  child.on("error", () => stop());
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(deadline);
      lifetime.signal.removeEventListener("abort", abort);
    };
    const abort = () => { cleanup(); reject(new Error(name + " stopped")); };
    const deadline = setTimeout(() => { cleanup(); reject(new Error(name + " did not start")); }, 15000);
    lifetime.signal.addEventListener("abort", abort, { once: true });
    output.on("line", line => {
      if (!line.startsWith(marker)) return;
      const port = Number(line.slice(marker.length));
      if (!Number.isInteger(port) || port < 1 || port > 65535) return;
      cleanup();
      resolve({ port, pid: child.pid });
    });
  });
}

async function checkHealth(origin, path) {
  for (let i = 0; i < 60; i++) {
    lifetime.signal.throwIfAborted();
    try {
      const result = await fetch(origin + path, { signal: AbortSignal.timeout(500), redirect: "error" });
      if (result.ok) return;
    } catch { /* The server is still initializing. */ }
    await delay(100, undefined, { signal: lifetime.signal });
  }
  throw new Error("Service did not become healthy");
}

async function main() {
  process.umask(0o077);
  const folders = Object.fromEntries(["Home", "Agent", "Bridge", "API", "Projects", "Temp"].map(name => [name, join(root, name)]));
  await Promise.all(Object.values(folders).map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  const project = join(folders.Projects, "示例项目");
  await mkdir(project, { recursive: true });
  const canonical = await realpath(project);
  const projects = [canonical];
  if (onboarding === "terminal-release") {
    const other = join(folders.Projects, "第二项目-011");
    await mkdir(other, { recursive: true });
    projects.push(await realpath(other));
  }
  const env = {
    HOME: folders.Home, TMPDIR: folders.Temp, PATH: join(resources, "node/bin") + ":/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PATH_TO_LABPILOT_BUNDLE: resources,
  };
  const apiToken = randomBytes(32).toString("hex");
  const bridgeToken = randomBytes(32).toString("hex");
  const api = await launch("FastAPI", python, [join(resources, "api-entry.py")], join(resources, "api"), {
    ...env, PYTHONPATH: join(resources, "api"), LABPILOT_API_TOKEN: apiToken,
    LABPILOT_STATE_DIR: folders.API, LABPILOT_ALLOWED_ROOTS: JSON.stringify([await realpath(folders.Projects), await realpath(folders.Bridge)]),
    LABPILOT_ALLOWED_PYTHONS: JSON.stringify([python]),
  }, "LABPILOT_API_PORT=");
  const apiOrigin = "http://127.0.0.1:" + api.port;
  await checkHealth(apiOrigin, "/health");
  const oneShot = await readFile(join(resources, "single-material-transport.json"), "utf8").catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  const bridge = await launch("Agent Bridge", process.execPath, [join(resources, "labpilot/apps/web/bridge/server.mjs")], folders.Bridge, {
    ...env, LABPILOT_DESKTOP: "1", LABPILOT_DESKTOP_FIXTURE: fixture ? "1" : "0", LABPILOT_AGENT_BRIDGE_PORT: "0", LABPILOT_BIND: "127.0.0.1",
    LABPILOT_AUTH_TOKEN: bridgeToken, LABPILOT_API_URL: apiOrigin + "/api/v1", LABPILOT_API_TOKEN: apiToken,
    PI_PROJECT_ROOTS: projects.join(";"), PI_CODING_AGENT_DIR: folders.Agent, LABPILOT_AGENT_DATA: folders.Bridge,
    LABPILOT_STATIC_DIR: join(resources, "web"), PI_RPC_ENTRY: join(resources, "packages/coding-agent/dist/bundle/rpc-entry.js"),
    LABPILOT_TEAM_RPC_ENTRY: join(resources, "packages/coding-agent/dist/bundle/rpc-entry.js"), LABPILOT_PYTHON: python,
    JITI_FS_CACHE: folders.Temp,
    ...(oneShot ? { LABPILOT_MATERIAL_SINGLE_TRANSPORT: oneShot } : {}),
  }, "LABPILOT_BRIDGE_PORT=");
  const bridgeOrigin = "http://127.0.0.1:" + bridge.port;
  await checkHealth(bridgeOrigin, "/bridge/health");
  if (fixture) {
    const evidence = onboarding ? { onboarding, prefilled: false } :
      await verifyServices({ bridgeOrigin, bridgeToken, apiOrigin, apiToken, canonical, root, signal: lifetime.signal });
    await writeFile(join(root, "service-evidence.json"), JSON.stringify({ api, bridge, supervisorPid: process.pid, ...evidence }, null, 2) + "\n");
  }
  process.stdout.write(JSON.stringify({ port: bridge.port, token: bridgeToken }) + "\n");
}

try {
  await main();
} catch (error) {
  if (fixture) console.error(error);
  if (!lifetime.signal.aborted) process.stdout.write(JSON.stringify({ failed: "本机服务" }) + "\n");
  stop();
  process.exitCode = 1;
}
