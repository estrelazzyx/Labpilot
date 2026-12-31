import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { testConfiguredModel } from "./team-model-probe.mjs";
import { ModelSettingsStore } from "./model-settings.mjs";
import { browseDirectories } from "./project-files.mjs";
import { ProjectImports } from "./project-imports.mjs";
import { createProviderAccounts, providerAccountCommands } from "./provider-accounts.mjs";
import { aggregateUsage } from "./usage-stats.mjs";
import { createTerminal } from "./terminal.mjs";
import { KnowledgeStore, knowledgeAgentArgs } from "./knowledge.mjs";
import { desktopGitStatus, desktopGitDiff, desktopGitHistory, desktopGitCommit, desktopGitCommitDiff } from "./desktop-git.mjs";
import { runTeamBenchmark } from "./material-routing.mjs";
import { materialResearch } from "./material-research.mjs";
import { markHandoffSources, prepareDialogueHandoff, searchDialogueHandoffEvidence, sendDialogueHandoff } from "./dialogue-handoff.mjs";
import { checkedDesktopView, checkedSession, desktopIndex } from "./desktop-navigation.mjs";
import { TeamService } from "./team-service.mjs";
import { Companion } from "./companion.mjs";
import { desktopContinuity } from "./desktop-continuity.mjs";
import { DesktopLocalStore } from "./desktop-local-store.mjs";
import { emptyPrivateDraft, hasPrivateDraft, isPrivateDraft } from "../src/agent/private-draft-wire.ts";
import { MAX_COMMAND_BYTES } from "../src/agent/bridge-wire.ts";
import { decodeKnowledgeQuestion } from "../src/agent/knowledge-wire.ts";
import {
  acceptsWebSocketRequest,
  checkBridgeAuth,
  requireAbsolutePath,
  requireConfiguredProject,
  requireSessionPath,
  rpcCommands,
  validateExtensionResponse,
} from "./security.mjs";

const port = Number(process.env.LABPILOT_AGENT_BRIDGE_PORT ?? 8788);
const desktop = process.env.LABPILOT_DESKTOP === "1";
const bindHost = process.env.LABPILOT_BIND ?? "127.0.0.1";
const authToken = process.env.LABPILOT_AUTH_TOKEN ?? "";
const allowedOrigins = (process.env.LABPILOT_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);
const staticDir = process.env.LABPILOT_STATIC_DIR ?? "";
const piEntry = process.env.PI_RPC_ENTRY ?? fileURLToPath(new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url));
const storage = process.env.LABPILOT_AGENT_DATA ?? join(homedir(), ".labpilot", "agent");
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const singleTransport = process.env.LABPILOT_MATERIAL_SINGLE_TRANSPORT
  ? { ...JSON.parse(process.env.LABPILOT_MATERIAL_SINGLE_TRANSPORT), ledger: join(storage, "single-material-attempt") }
  : undefined;
const modelSettings = new ModelSettingsStore(agentDir);
let knowledge;
let teams;
const envProjects = await Promise.all(
  (process.env.PI_PROJECT_ROOTS ?? process.env.PI_PROJECT_CWD ?? process.cwd())
    .split(";")
    .map(path => realpath(path)),
);
const desktopViewFile = join(storage, "desktop-view.json");
const desktopSpacesFile = join(storage, "desktop-spaces.json");
const drafts = new DesktopLocalStore(join(storage, "desktop-drafts.json"), writeJsonAtomic, 48);
const runs = new DesktopLocalStore(join(storage, "desktop-ordinary-runs.json"), writeJsonAtomic, 64);
const boot = randomUUID();
const activeOrdinary = new Set();
const MAX_ACTIVE_ORDINARY = 4;
const PARTIAL_LIMIT = 256 * 1024;
const RECOVERY_TEXT_LIMIT = 8 * 1024;
const spaceOf = view => ["team", "team_home"].includes(view?.kind) ? "team" : "dialogue";
// Keep the identity of an unsaved conversation off the client-facing navigation objects.
const draftIds = new WeakMap();
const isBlankDialogue = view => view?.kind === "draft" || view?.kind === "project";
let desktopWrite = Promise.resolve();
const readDesktopSpaces = async () => {
  try {
    const saved = JSON.parse(await readFile(desktopSpacesFile, "utf8"));
    return Array.isArray(saved) ? saved.filter(view => view && typeof view.project === "string") : [];
  } catch { return []; }
};
const persistDesktopLocation = (view, active, expectedDraft) => {
  const operation = desktopWrite.then(async () => {
    const savedViews = await readDesktopSpaces();
    const sameSpace = item => item.project === view.project && spaceOf(item) === spaceOf(view);
    if (expectedDraft) {
      // Another window may have opened a new draft or switched workspaces during the reply.
      const matches = item => item.project === view.project && item.kind === expectedDraft.kind &&
        item.draftId === draftIds.get(expectedDraft);
      const prior = savedViews.find(sameSpace);
      if (prior && !matches(prior)) return;
      try { active = matches(JSON.parse(await readFile(desktopViewFile, "utf8"))); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await checkedSession(storage, view.project, view.session);
    }
    const views = savedViews.filter(item => !sameSpace(item));
    const saved = draftIds.has(view) ? { ...view, draftId: draftIds.get(view) } : view;
    await writeJsonAtomic(desktopSpacesFile, [...views.slice(-79), saved], 0o600);
    if (active) await writeJsonAtomic(desktopViewFile, saved, 0o600);
  });
  desktopWrite = operation.catch(() => {});
  return operation;
};
const teamService = () => {
  knowledge ??= new KnowledgeStore(storage);
  teams ??= new TeamService({ storage, knowledge, singleTransport, rpcEntry: process.env.LABPILOT_TEAM_RPC_ENTRY ?? piEntry, node: process.env.PI_NODE,
    simulated: desktop && process.env.LABPILOT_DESKTOP_FIXTURE === "1",
    probeModel: selection => testConfiguredModel(selection, signal => ModelRuntime.create({
      authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"),
      refreshOnCreate: false, allowModelNetwork: false, signal,
    })),
    availableModels: async () => (await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") })).getAvailable(),
  });
  return teams;
};
const projectsFile = join(storage, "projects.json");
const userProjects = new Set();
try {
  const saved = JSON.parse(await readFile(projectsFile, "utf8"));
  if (Array.isArray(saved.projects)) {
    for (const path of saved.projects) {
      if (typeof path !== "string" || !path.startsWith("/")) continue;
      try { userProjects.add(await realpath(path)); } catch { /* removed from disk */ }
    }
  }
} catch { /* first run */ }
const projectRegistry = new Set([...envProjects, ...userProjects]);

async function persistProjects() {
  await mkdir(storage, { recursive: true, mode: 0o700 });
  await writeJsonAtomic(projectsFile, { projects: [...userProjects] }, 0o600);
}

async function writeJsonAtomic(path, value, mode) {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode, flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function registerProject(input, create) {
  const requested = requireAbsolutePath(input);
  if (create) {
    try {
      const existing = await stat(requested);
      if (!existing.isDirectory()) throw new Error("Path exists and is not a directory.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await mkdir(requested, { recursive: true, mode: 0o755 });
  }
  const resolved = await realpath(requested);
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error("Project path is not a directory.");
  projectRegistry.add(resolved);
  userProjects.add(resolved);
  await persistProjects();
  return { project: resolved, projects: [...projectRegistry] };
}

const fixturePort = key => desktop && process.env.LABPILOT_DESKTOP_FIXTURE === "1" ? Number(process.env[key]) || undefined : undefined;
const companion = desktop ? new Companion({
  getService: teamService,
  getModels: async () => (await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"),
    refreshOnCreate: false, allowModelNetwork: false,
  })).getAvailable(),
  allowedProject: project => projectRegistry.has(project),
  hostPort: fixturePort("LABPILOT_COMPANION_FIXTURE_PORT"),
  uiPort: fixturePort("LABPILOT_COMPANION_FIXTURE_UI_PORT"),
}) : undefined;
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

const http = createServer(async (request, response) => {
  if (desktop) {
    const authority = `127.0.0.1:${request.socket.localPort}`;
    if (request.headers.host !== authority) {
      response.writeHead(403).end();
      return;
    }
    response.setHeader("Content-Security-Policy",
      `default-src 'self'; connect-src 'self' ws://${authority}; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`);
    response.setHeader("Cache-Control", "no-store");
  }
  if (request.url === "/bridge/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (!staticDir || request.method !== "GET") {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "not found" }));
    return;
  }
  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    const requested = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
    let filePath = join(staticDir, requested);
    if (!filePath.startsWith(staticDir)) throw new Error("Traversal blocked.");
    try {
      if ((await stat(filePath)).isDirectory()) filePath = join(filePath, "index.html");
    } catch {
      filePath = join(staticDir, "index.html");
    }
    const body = await readFile(filePath);
    response.writeHead(200, { "content-type": mimeTypes[extname(filePath)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "error" }));
  }
});

const wss = new WebSocketServer({ server: http, path: "/ws", maxPayload: MAX_COMMAND_BYTES,
  verifyClient: ({ origin, req }) => {
    if (desktop) {
      const authority = `127.0.0.1:${req.socket.localPort}`;
      return req.headers.host === authority && origin === "http://" + authority;
    }
    return acceptsWebSocketRequest(origin, req.headers.host, port, allowedOrigins.length ? allowedOrigins : undefined);
  },
});

async function connectWorkspace(socket) {
  let temp;
  const initialization = (async () => {
    temp = await mkdtemp(join(tmpdir(), "labpilot-policy-"));
    const policy = join(temp, "policy");
    await writeFile(policy, "read-only", { mode: 0o600 });
    return policy;
  })();
  let child;
  let project = [...projectRegistry][0];
  let permission = "read-only";
  let sessionDir;
  let desktopView;
  let desktopDialogue;
  let desktopTeam;
  let ordinaryBusy = false;
  let ordinaryStarted = false;
  let partial;
  let runKey;
  let runRecord;
  let pendingDraft;
  let checkpointTimer;
  let interruptedRecord;
  let interrupted = false;
  const checkpoint = () => {
    if (!runKey || !runRecord || !partial?.text) return;
    if (runRecord.text?.length >= RECOVERY_TEXT_LIMIT && runRecord.truncated) return;
    runRecord.text = partial.text.slice(0, RECOVERY_TEXT_LIMIT);
    runRecord.truncated = partial.truncated || partial.text.length > RECOVERY_TEXT_LIMIT;
    void runs.update(runKey, { ...runRecord }).catch(() => {});
  };
  const submissions = new Map();
  const finishRun = () => {
    if (!runKey) return;
    const key = runKey;
    const retained = runRecord?.failed ? { ...runRecord } : null;
    // Save the session before dropping the checkpoint, even if no client can send desktop_visit.
    const sessionSaved = pendingDraft?.completed && !retained && persistDesktopLocation(
      { kind: "session", project, session: runRecord.session }, desktopView === pendingDraft.view, pendingDraft.view);
    pendingDraft = undefined;
    runKey = undefined;
    runRecord = undefined;
    clearTimeout(checkpointTimer);
    checkpointTimer = undefined;
    activeOrdinary.delete(key);
    socket.scheduleExpiry?.();
    void runs.update(key, retained, () => sessionSaved).catch(() => {});
  };
  const desktopLocations = () => ({ desktopView, desktopDialogue, desktopTeam });
  let currentSession;
  let currentSessionId;
  let handoffSources = new Map();
  let handoffSourcePath;
  const handoffPreviews = new Map();
  const materialPreviews = new Map();
  let library = null;
  let ready = false;
  let closed = false;
  let authed = !authToken;
  const pendingUiRequests = new Set();
  const send = (kind, payload) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!socket.isRetained && socket.bufferedAmount > 2 * 1024 * 1024) {
      socket.close(1013, "Connection is not reading results.");
      return;
    }
    socket.send(JSON.stringify({ kind, payload }));
  };
  const stop = () => { if (child) { const old = child; child = undefined; old.kill("SIGTERM"); const timer = setTimeout(() => old.kill("SIGKILL"), 3000); timer.unref(); old.once("exit", () => clearTimeout(timer)); } };
  let accounts;
  let terminal;
  let terminalLease;
  const imports = new ProjectImports(storage);
  socket.on("idle", () => { if (!ordinaryBusy) socket.close(); });
  socket.on("owner_lost", () => {
    void terminal?.dispose();
    terminal = undefined;
    terminalLease = undefined;
    accounts?.dispose();
    accounts = undefined;
    if (permission !== "read-only" || library) { socket.close(); return; }
    for (const id of pendingUiRequests) child?.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id, cancelled: true })}\n`);
    pendingUiRequests.clear();
  });
  socket.on("close", () => {
    closed = true;
    clearTimeout(checkpointTimer);
    if (runKey) activeOrdinary.delete(runKey);
    stop();
    terminal?.dispose();
    accounts?.dispose();
    void imports.dispose();
    void initialization.catch(() => {}).then(async () => {
      if (temp) await rm(temp, { recursive: true, force: true });
    }).catch(error => console.error(error));
  });
  const launch = async () => {
    const policy = await initialization;
    if (closed) return;
    if (runKey) throw new Error("请先完成或停止当前回复。");
    socket.changeScope?.();
    handoffSources = new Map();
    handoffPreviews.clear();
    stop(); ready = false; ordinaryBusy = false; ordinaryStarted = false; partial = undefined; pendingUiRequests.clear();
    const projectKey = createHash("sha256").update(project).digest("hex");
    sessionDir = library ? join(storage, "knowledge", "sessions", projectKey, library.id) : join(storage, projectKey);
    await mkdir(sessionDir, { recursive: true, ...(library ? { mode: 0o700 } : {}) });
    if (closed) return;
    const agentArgs = library
      ? knowledgeAgentArgs
      : ["--no-extensions", "-e", fileURLToPath(new URL("../../pi-extension/index.ts", import.meta.url)), "-e", fileURLToPath(new URL("permissions.ts", import.meta.url)), "-e", fileURLToPath(new URL("../../pi-extension/subagents.ts", import.meta.url))];
    const processChild = spawn(process.env.PI_NODE ?? process.execPath,
      [piEntry, "--session-dir", sessionDir, ...(currentSession ? ["--session", currentSession] : []), ...agentArgs], {
        cwd: project,
        env: { ...process.env, LABPILOT_PERMISSION_FILE: policy, ...(socket.isRetained && !library ? { PI_RPC_DISABLE_AUTO_RETRY: "1" } : {}) },
        stdio: ["pipe", "pipe", "pipe"],
      });
    child = processChild;
    let buffer = "";
    processChild.stdout.setEncoding("utf8");
    processChild.stdout.on("data", chunk => {
      if (child !== processChild) return;
      buffer += chunk;
      const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const payload = JSON.parse(line);
          if (payload.type === "response" && payload.command === "get_state" && payload.success) {
            // Pi assigns a new file name if the first assistant message never reached disk.
            if (payload.id === "bridge-init" && interruptedRecord && !currentSession && !library &&
                isBlankDialogue(desktopDialogue) && payload.data?.messageCount === 0) {
              interruptedRecord = { ...interruptedRecord, session: payload.data.sessionFile?.split("/").at(-1) };
            }
            currentSession = payload.data?.sessionFile;
            currentSessionId = payload.data?.sessionId;
            if (socket.isRetained) socket.scope = { project, sessionId: currentSessionId };
            // Immediately handled Pi commands may finish without starting a model run.
            if (!ordinaryStarted && payload.data?.isStreaming === false &&
              (!runKey || [...submissions.values()].at(-1)?.response)) {
              ordinaryBusy = false;
              finishRun();
            }
          }
          if (payload.type === "agent_start") ordinaryStarted = ordinaryBusy = true;
          if (payload.type === "agent_settled") {
            ordinaryStarted = ordinaryBusy = false;
            finishRun();
            socket.scheduleExpiry?.();
          }
          if (payload.type === "response" && payload.command === "prompt") {
            const record = [...submissions.entries()].find(([, item]) => item.rpcId === payload.id);
            if (record) {
              const [submission, entry] = record;
              entry.response = { success: payload.success, error: payload.error };
              send("event", { type: "ordinary_submission", submission, ...entry.response });
            }
            if (!ordinaryStarted && !payload.success) {
              ordinaryBusy = false;
              finishRun();
            }
            if (record && !ordinaryStarted && payload.success) {
              processChild.stdin.write('{"id":"bridge-preflight","type":"get_state"}\n');
            }
          }
          if (socket.isRetained) {
            if (payload.type === "message_start" && payload.message?.role === "assistant") partial = { text: "", truncated: false };
            if (payload.type === "message_update" && partial && payload.assistantMessageEvent?.type === "text_delta") {
              const delta = payload.assistantMessageEvent.delta;
              if (typeof delta === "string") {
                const remaining = PARTIAL_LIMIT - partial.text.length;
                partial.text += delta.slice(0, remaining);
                partial.truncated ||= delta.length > remaining;
                if (runRecord && !runRecord.text) checkpoint();
                else if (runRecord && !checkpointTimer) {
                  checkpointTimer = setTimeout(() => { checkpointTimer = undefined; checkpoint(); }, 350);
                  checkpointTimer.unref();
                }
              }
            }
            if (payload.type === "message_end" && payload.message?.role === "assistant") {
              if (pendingDraft) pendingDraft.completed = ["stop", "length"].includes(payload.message.stopReason);
              if (runRecord && payload.message.stopReason === "error") {
                checkpoint();
                runRecord.failed = true;
                interruptedRecord = runRecord;
                socket.updateReady({ interrupted: true });
              }
              partial = undefined;
            }
            if (payload.type === "response" && payload.command === "get_messages" && payload.success) {
              payload.data.live = partial && { ...partial };
              if (interruptedRecord && interruptedRecord.session === currentSession?.split("/").at(-1)) {
                const complete = payload.data.messages?.some(message => message.role === "assistant" &&
                  message.timestamp >= interruptedRecord.started && ["stop", "length"].includes(message.stopReason));
                if (!complete) payload.data.interrupted = { text: interruptedRecord.text, truncated: interruptedRecord.truncated };
              }
            }
          }
          if (desktop && !library && !ordinaryBusy && payload.type === "response" &&
              payload.command === "get_messages" && payload.success) {
            handoffSourcePath = currentSession;
            handoffSources = markHandoffSources(project, currentSession, payload.data?.messages);
          }
          if (payload.id === "bridge-init") {
            currentSession = payload.data?.sessionFile;
            ready = payload.success;
            send("ready", { project, projects: [...projectRegistry], permission, library, interrupted, authRequired: Boolean(authToken), ...(desktop ? desktopLocations() : {}) });
            interrupted = false;
          } else {
            if (payload.type === "extension_ui_request" && ["confirm", "select", "input", "editor"].includes(payload.method)) {
              if (socket.isRetained && !socket.owner) {
                processChild.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: payload.id, cancelled: true })}\n`);
                continue;
              }
              pendingUiRequests.add(payload.id);
            }
            send(payload.type === "response" ? "response" : "event", payload);
          }
        } catch { send("error", { message: "Pi emitted invalid JSON." }); }
      }
    });
    processChild.stderr.setEncoding("utf8");
    processChild.stderr.on("data", chunk => { console.error(String(chunk).trim()); send("error", { message: String(chunk).trim() }); });
    processChild.stdin.on("error", error => send("error", { message: error.message }));
    processChild.on("error", error => { send("error", { message: error.message }); socket.close(1011); });
    processChild.on("exit", (code, signal) => { if (child === processChild) { ready = false; send("error", { message: `Pi exited (${code ?? signal}).` }); socket.close(1011); } });
    processChild.stdin.write(`${JSON.stringify({ id: "bridge-init", type: "get_state" })}\n`);
  };
  const checkedView = view => checkedDesktopView(storage, projectRegistry, teamService().store, view);
  const savedView = async stored => {
    const view = await checkedView(stored);
    if (isBlankDialogue(view) && typeof stored.draftId === "string") draftIds.set(view, stored.draftId);
    return view;
  };
  const remembered = async projectPath => {
    await desktopWrite;
    const saved = (await readDesktopSpaces()).filter(item => item.project === projectPath);
    const locations = {};
    for (const view of saved) {
      try { locations[spaceOf(view)] = await savedView(view); }
      catch { /* Restore the workspace without a removed session. */ }
    }
    return locations;
  };
  const sessionPath = async view => view?.kind === "session" ? (await checkedSession(storage, view.project, view.session)).path : undefined;
  const restoreDialogue = async view => {
    const session = await sessionPath(view);
    if (!socket.isRetained || !view) return { view, session };
    const entry = (await runs.list()).findLast(({ key, value }) =>
      value.project === view.project && (value.boot !== boot || !activeOrdinary.has(key)) &&
      (view.kind === "session" ? value.session === view.session :
        value.viewKind === view.kind && value.draftId === draftIds.get(view)));
    const record = entry?.value;
    if (record?.session && !session) {
      try {
        const recovered = { kind: "session", project: view.project, session: record.session };
        return { view: recovered, session: await sessionPath(recovered), record };
      } catch (error) {
        if (error.code !== "ENOENT") return { view };
        // Retrying an unfiled first reply will use a different session name and checkpoint key.
        return { view, record: { ...record, previousKey: entry.key } };
      }
    }
    return { view, session, record };
  };
  const selectDesktop = async (target, policy, fresh = false) => {
    const sameProject = target.project === project;
    const team = spaceOf(target) === "team";
    const sameProcess = sameProject && (team || target === desktopDialogue);
    if (!sameProcess && ordinaryBusy) throw new Error("当前对话仍在回复，请先完成或停止。");
    const newDraft = fresh && isBlankDialogue(target);
    if (newDraft) draftIds.set(target, randomUUID());
    const locations = sameProject ? { dialogue: desktopDialogue, team: desktopTeam } : await remembered(target.project);
    const dialogue = team ? locations.dialogue ?? { kind: "project", project: target.project } : target;
    const next = sameProcess || newDraft ? { view: dialogue } : await restoreDialogue(dialogue);
    const active = team ? target : next.view;
    if (team && next.view !== dialogue) await persistDesktopLocation(next.view, false);
    await persistDesktopLocation(active, true);
    desktopView = active;
    desktopDialogue = next.view;
    desktopTeam = team ? target : locations.team;
    if (sameProcess) {
      send("event", { type: "desktop_view", ...desktopLocations() });
      return;
    }
    await terminal?.dispose();
    terminal = undefined;
    project = target.project;
    interruptedRecord = next.record;
    interrupted = Boolean(interruptedRecord);
    currentSession = next.session;
    library = null;
    permission = "read-only";
    await writeFile(policy, permission);
    await launch();
  };
  let queue = Promise.resolve();
  // Browsers can send authentication before the permission file is ready.
  socket.on("message", data => {
    queue = queue.then(async () => {
      const policy = await initialization;
      if (closed) return;
      let command;
      try {
        command = JSON.parse(String(data));
        if (!command || typeof command.type !== "string") throw new Error("Invalid command.");
        if (socket.isRetained && !socket.accepts(command)) return;
        const respond = result => send("response", { id: command.id, type: "response", command: command.type, success: true, data: result });
        if (!checkBridgeAuth(command, authed, authToken)) {
          if (command.type === "auth") throw new Error("Invalid bridge token.");
          throw new Error("Bridge authentication required.");
        }
        if (command.type === "auth") {
          const needsLaunch = !authed;
          authed = true;
          respond({ authed: true });
          if (needsLaunch) {
            if (desktop) {
              let saved;
              try { saved = await savedView(JSON.parse(await readFile(desktopViewFile, "utf8"))); }
              catch { /* A fresh installation starts in ordinary dialogue. */ }
              if (saved) project = saved.project;
              const prior = await remembered(project);
              const dialogue = saved && spaceOf(saved) === "dialogue" ? saved : prior.dialogue ?? { kind: "project", project };
              const restored = await restoreDialogue(dialogue);
              desktopDialogue = restored.view;
              desktopView = spaceOf(saved) === "team" ? saved : desktopDialogue;
              desktopTeam = spaceOf(saved) === "team" ? saved : prior.team;
              currentSession = restored.session;
              interruptedRecord = restored.record;
              interrupted = Boolean(interruptedRecord);
              if (desktopDialogue !== dialogue) await persistDesktopLocation(desktopDialogue, desktopView === desktopDialogue);
            }
            await launch();
          }
          return;
        }
        if (command.type.startsWith("desktop_")) {
          if (!desktop) throw new Error("此功能仅在本机桌面版提供。");
          if (!ready) throw new Error("正在初始化工作区。");
          if (["desktop_companion_status", "desktop_companion_enable", "desktop_companion_revoke", "desktop_companion_pair_code", "desktop_companion_revoke_device", "desktop_companion_diagnostic"].includes(command.type)) {
            respond(await companion.desktop(project, command));
            return;
          }
          if (["desktop_material_options", "desktop_material_preview", "desktop_material_plan", "desktop_material_submit", "desktop_material_benchmark"].includes(command.type)) {
            const benchmark = command.type === "desktop_material_benchmark";
            if (library || ordinaryBusy || !projectRegistry.has(project) || desktopView?.project !== project ||
                !(benchmark ? ["team", "team_home"] : ["project", "draft", "session", "team"]).includes(desktopView.kind)) throw new Error("请在当前项目的相应工作区操作，等待当前回复结束。");
            const scope = project;
            const view = desktopView;
            const group = view.kind === "team" ? { teamId: view.teamId, chatId: view.chatId } : undefined;
            const origin = JSON.stringify([view.kind, view.session ?? null, group]);
            const service = teamService();
            const models = await (await ModelRuntime.create({ authPath: join(agentDir, "auth.json"),
              modelsPath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false })).getAvailable();
            if (scope !== project || view !== desktopView || ordinaryBusy) throw new Error("当前会话已切换，请重新预览。");
            respond(benchmark ? await runTeamBenchmark(service, scope, command.teamId, command, models)
              : await materialResearch(service, scope, origin, command, materialPreviews, models, group));
            return;
          }
          if (command.type === "desktop_handoff_prepare" || command.type === "desktop_handoff_send" || command.type === "desktop_handoff_evidence") {
            const session = currentSession?.split("/").at(-1);
            if (library || ordinaryBusy || !session || desktopView?.kind !== "session" ||
                desktopView.project !== project || desktopView.session !== session) {
              throw new Error("请回到这条回复所属的普通对话，等待回复结束。");
            }
            const service = teamService();
            const origin = { project, path: currentSession, view: desktopView };
            const models = command.type === "desktop_handoff_prepare" || command.mode === "workflow"
              ? await service.availableModels().catch(() => []) : [];
            if (origin.project !== project || origin.path !== currentSession || origin.view !== desktopView || library || ordinaryBusy) {
              throw new Error("普通对话已切换，请重新打开交接。");
            }
            const available = handoffSourcePath === currentSession ? handoffSources : new Map();
            if (command.type === "desktop_handoff_prepare") {
              respond(prepareDialogueHandoff(service.store, project, session, command.sourceRef, available, handoffPreviews, models, service.knowledge));
            } else if (command.type === "desktop_handoff_evidence") {
              respond(searchDialogueHandoffEvidence(service, project, session, command, available, handoffPreviews));
            } else {
              respond(sendDialogueHandoff(service, project, session, command, available, handoffPreviews, models));
            }
            return;
          }
          if (["desktop_task_templates", "desktop_task_template_save", "desktop_deliverables", "desktop_deliverable_read"].includes(command.type)) {
            if (!projectRegistry.has(project)) throw new Error("请先打开登记的项目。");
            const work = teamService().store.projectWork;
            if (command.type === "desktop_task_templates") respond(work.templates(project));
            else if (command.type === "desktop_task_template_save") respond(work.saveTemplate(project, command));
            else if (command.type === "desktop_deliverables") respond(work.index(project));
            else {
              const delivery = work.detail(project, command.key);
              const service = teamService();
              const chat = service.store.chat(project, delivery.view.teamId, delivery.view.chatId);
              const evidence = service.evidenceView(project, chat, delivery.key.turn);
              const evidenceBlocked = evidence.some(link => !link.available);
              respond({ ...delivery, evidence, evidenceBlocked, canContinue: delivery.canContinue && !evidenceBlocked });
            }
            return;
          }
          if (command.type === "desktop_run_index") { respond(teamService().runIndex(projectRegistry, command.filter)); return; }
          if (command.type === "desktop_index") { respond(await desktopIndex(storage, projectRegistry, teamService().store, desktopDialogue)); return; }
          if (command.type === "desktop_draft_get" || command.type === "desktop_draft_put") {
            const key = command.key;
            if (!Array.isArray(key) || key[1] !== project) throw new Error("草稿不属于当前项目。");
            const [space, , scopeId, chatId] = key;
            let isPrivate = false;
            if (space === "dialogue" && key.length === 3 && typeof scopeId === "string") {
              if (scopeId.startsWith("library/")) {
                knowledge ??= new KnowledgeStore(storage);
                knowledge.requireLibrary(project, scopeId.slice(8));
              } else if (scopeId) await checkedSession(storage, project, scopeId);
            } else if (space === "team" && key.length === 4 && typeof scopeId === "string" && typeof chatId === "string") {
              isPrivate = teamService().store.chat(project, scopeId, chatId).private;
            } else throw new Error("未知草稿位置。");
            const id = JSON.stringify(key);
            if ("privateDraft" in command && !isPrivate) throw new Error("草稿范围选项仅用于当前角色私聊。");
            if (command.type === "desktop_draft_get") {
              const value = (await drafts.list()).find(item => item.key === id)?.value;
              if (command.privateDraft === true) {
                if (value !== undefined && typeof value !== "string" && !isPrivateDraft(value)) throw new Error("无法识别私聊草稿范围。");
                respond(isPrivateDraft(value) ? value : { ...emptyPrivateDraft, text: value ?? "", reviewRequired: !!value });
              } else {
                if (isPrivate && (typeof value === "string" && !!value ||
                    isPrivateDraft(value) && (value.explicitEvidence || value.keepEvidencePrivate || value.reviewRequired))) {
                  throw new Error("此私聊草稿带有范围，请更新客户端后打开。");
                }
                respond(isPrivateDraft(value) ? value.text : value ?? "");
              }
            } else {
              if (typeof command.text !== "string" || command.text.length > 12_000) throw new Error("草稿超过保存限制。");
              if ("privateDraft" in command) {
                const value = command.privateDraft;
                if (!isPrivateDraft(value) || value.text !== command.text) throw new Error("无效的私聊草稿范围。");
                await drafts.update(id, hasPrivateDraft(value) ? { ...emptyPrivateDraft, text: value.text,
                  explicitEvidence: value.explicitEvidence, keepEvidencePrivate: value.keepEvidencePrivate, reviewRequired: value.reviewRequired } : null);
              } else {
                await drafts.update(id, command.text || null, previous => {
                  if (isPrivateDraft(previous) && (previous.explicitEvidence || previous.keepEvidencePrivate || previous.reviewRequired)) {
                    throw new Error("此私聊草稿带有范围，请更新客户端后修改。");
                  }
                });
              }
              respond(true);
            }
            return;
          }
          if (command.type === "desktop_submission") {
            const submission = submissions.get(command.submission);
            respond(submission ? submission.response ?? { pending: true } : null);
            return;
          }
          if (command.type.startsWith("desktop_git_")) {
            if (project !== command.project || !projectRegistry.has(project)) throw new Error("项目已切换，请刷新 Git 面板。");
            const gitProject = project;
            const result = {
              desktop_git_status: () => desktopGitStatus(gitProject),
              desktop_git_diff: () => desktopGitDiff(gitProject, command.section, command.path),
              desktop_git_history: () => desktopGitHistory(gitProject),
              desktop_git_commit: () => desktopGitCommit(gitProject, command.commit),
              desktop_git_commit_diff: () => desktopGitCommitDiff(gitProject, command.commit, command.path),
            }[command.type];
            if (typeof result !== "function" || !Object.hasOwn({ desktop_git_status: true, desktop_git_diff: true,
              desktop_git_history: true, desktop_git_commit: true, desktop_git_commit_diff: true }, command.type)) throw new Error("未知 Git 操作。");
            void Promise.resolve().then(result).then(respond).catch(error => send("response", {
              id: command.id, type: "response", command: command.type, success: false, error: error.message,
            }));
            return;
          }
          if (command.type === "desktop_space") {
            if (!["dialogue", "team"].includes(command.space)) throw new Error("未知工作区。");
            const targetProject = requireConfiguredProject([...projectRegistry], command.project ?? project);
            const sameProject = targetProject === project;
            const prior = sameProject ? { dialogue: desktopDialogue, team: desktopTeam } : await remembered(targetProject);
            const target = prior[command.space] ?? await checkedView({ project: targetProject,
              kind: command.space === "team" ? "team_home" : "project" });
            await selectDesktop(target, policy);
            respond(desktopView);
            return;
          }
          if (command.type !== "desktop_open" && command.type !== "desktop_visit") throw new Error("未知导航操作。");
          const view = await checkedView(command.view);
          if (command.type === "desktop_open") {
            await selectDesktop(view, policy, true);
          } else {
            const space = spaceOf(view);
            if (project !== view.project || (library && space === "dialogue")) throw new Error("项目已切换。");
            if (view.kind === "session" && currentSession !== await sessionPath(view)) throw new Error("会话尚未打开。");
            const active = spaceOf(desktopView) === space;
            await persistDesktopLocation(view, active);
            if (space === "team") desktopTeam = view;
            else desktopDialogue = view;
            if (active) desktopView = view;
            send("event", { type: "desktop_view", ...desktopLocations() });
          }
          respond(view);
          return;
        }
        if (["terminal_open", "terminal_input", "terminal_resize", "terminal_close"].includes(command.type)) {
          if (library && command.type !== "terminal_close") throw new Error("知识库会话不运行终端。");
          if (desktop) {
            if (!socket.isRetained || !socket.owner || !ready) throw new Error("请从已连接的本机工作台启动终端。");
            if (command.project !== project || !projectRegistry.has(project)) throw new Error("终端不属于当前已授权的项目。请重新启动终端。");
            if (command.type === "terminal_open") {
              if (command.confirmed !== true || typeof command.lease !== "string" || !/^[0-9a-f-]{36}$/.test(command.lease)) {
                throw new Error("请在当前项目确认启动手动终端。");
              }
              if (await realpath(project).catch(() => "") !== project) throw new Error("项目路径已不可用或已改变。请重新选择项目。");
              if (!socket.accepts(command)) throw new Error("连接已断开，请重新确认启动终端。");
              if (terminal && terminalLease !== command.lease) throw new Error("当前项目已有打开的终端。");
              terminalLease = command.lease;
            } else if (!terminal || command.lease !== terminalLease) {
              if (command.type === "terminal_close") { respond({ closed: true }); return; }
              throw new Error("终端已关闭，请重新启动。");
            }
          } else if (command.type !== "terminal_close" && permission !== "full") {
            throw new Error("交互终端需要完全访问权限，请先在权限菜单中切换。");
          }
          if (!terminal && command.type === "terminal_close") { respond({ closed: true }); return; }
          const instance = terminal ?? createTerminal({ cwd: project, desktop, onEvent: event => {
            if (terminal !== instance) return;
            if (socket.bufferedAmount > 2 * 1024 * 1024) {
              void terminal?.dispose(); socket.close(1013, "Terminal output exceeded connection buffer."); return;
            }
            send("event", { ...event, ...(desktop ? { lease: terminalLease } : {}) });
          } });
          terminal = instance;
          try { respond(await instance.handle(command)); }
          finally {
            if (desktop && command.type === "terminal_close" && terminal === instance) {
              terminal = undefined;
              terminalLease = undefined;
            }
          }
          return;
        }
        if (providerAccountCommands.has(command.type)) {
          accounts ??= await createProviderAccounts({ agentDir, onEvent: event => {
            send("event", event);
            if (event.type === "provider_account_finished" && ["completed", "saved_refresh_failed"].includes(event.status)) {
              queue = queue.then(() => launch()).catch(error => send("error", { message: error.message }));
            }
          } });
          const result = await accounts.handle(command);
          respond(result);
          if (command.type === "logout_provider_account") await launch();
          return;
        }
        if (command.type === "browse_directories") { respond(await browseDirectories(command)); return; }
        if (command.type === "begin_project_import") { respond(await imports.begin(command.name)); return; }
        if (command.type === "import_project_file") { respond(await imports.file(command.importId, command.path, command.content)); return; }
        if (command.type === "finish_project_import") { respond(await registerProject(await imports.finish(command.importId), false)); return; }
        if (command.type === "cancel_project_import") { await imports.cancel(command.importId); respond({ cancelled: true }); return; }
        if (command.type === "add_project" || command.type === "create_project") {
          respond(await registerProject(command.path, command.type === "create_project"));
          return;
        }
        if (command.type === "set_project") {
          const selectedProject = requireConfiguredProject([...projectRegistry], command.path);
          if (desktop) {
            await selectDesktop({ kind: "project", project: selectedProject }, policy, true);
            return;
          }
          await terminal?.dispose(); terminal = undefined;
          project = selectedProject; currentSession = undefined; library = null; permission = "read-only"; await writeFile(policy, permission); await launch(); return;
        }
        if (!ready) throw new Error("Pi is initializing.");
        if (command.type.startsWith("team_")) {
          if (command.type === "team_model_probe" && !projectRegistry.has(project)) throw new Error("请先打开登记的项目。");
          const operation = teamService().command(project, command);
          if (command.type === "team_history" || command.type === "team_model_probe" || command.type.startsWith("team_patch_")) {
            void operation.then(respond).catch(error => send("response", {
              id: command.id, type: "response", command: command.type, success: false, error: error.message,
            }));
            return;
          }
          respond(await operation);
          return;
        }
        if (command.type.startsWith("knowledge_")) {
          knowledge ??= new KnowledgeStore(storage);
          switch (command.type) {
            case "knowledge_list": respond(knowledge.list(project)); return;
            case "knowledge_create": respond(knowledge.create(project, command.name)); return;
            case "knowledge_documents": respond(knowledge.documents(project, command.libraryId)); return;
            case "knowledge_import": respond(knowledge.import(project, command.libraryId, command.name, command.content)); return;
            case "knowledge_search": respond(knowledge.search(project, command.libraryId, command.query)); return;
            case "knowledge_open": {
              const next = command.libraryId === null ? null : knowledge.requireLibrary(project, command.libraryId);
              if (next?.id !== library?.id) {
                if (desktop && ordinaryBusy) throw new Error("对话仍在回复，请先完成或停止再打开知识库。");
                await terminal?.dispose(); terminal = undefined;
                currentSession = undefined;
                permission = "read-only";
                await writeFile(policy, permission);
                library = next;
                await launch();
              }
              respond(next);
              return;
            }
            case "knowledge_ask": {
              if (!library || library.id !== command.libraryId) throw new Error("请先打开此知识库。");
              const message = knowledge.prepareQuestion(project, library.id, command.question);
              if (!message) { respond({ noMatches: true }); return; }
              ordinaryBusy = true;
              child.stdin.write(`${JSON.stringify({ id: command.id, type: "prompt", message })}\n`);
              return;
            }
          }
        }
        if (library && ["prompt", "steer", "follow_up"].includes(command.type)) throw new Error("请通过知识库提问。");
        if (command.type === "set_permission") {
          if (library && command.mode !== "read-only") throw new Error("知识库会话仅支持只读问答。");
          if (!["read-only", "confirm", "full"].includes(command.mode)) throw new Error("Invalid permission mode.");
          if (!desktop && command.mode !== "full") { await terminal?.dispose(); terminal = undefined; }
          permission = command.mode; await writeFile(policy, permission); respond({ mode: permission }); return;
        }
        if (command.type === "get_model_settings") {
          respond(await modelSettings.list()); return;
        }
        if (command.type === "save_model_provider") {
          if (desktop && ordinaryBusy) throw new Error("对话仍在回复，请先完成或停止再更改厂商配置。");
          const result = await modelSettings.upsert(command.provider, { createOnly: command.createOnly === true });
          respond(result); await launch(); return;
        }
        if (command.type === "delete_model_provider") {
          if (desktop && ordinaryBusy) throw new Error("对话仍在回复，请先完成或停止再更改厂商配置。");
          const result = await modelSettings.delete(command.providerId);
          respond(result); await launch(); return;
        }
        if (command.type === "get_usage_stats") {
          const files = [];
          for (const name of await readdir(sessionDir)) {
            if (!name.endsWith(".jsonl")) continue;
            const path = join(sessionDir, name);
            files.push({ mtimeMs: (await stat(path)).mtimeMs, text: await readFile(path, "utf8") });
          }
          respond(aggregateUsage(files)); return;
        }
        if (command.type === "list_sessions") {
          const sessions = [];
          for (const name of await readdir(sessionDir)) {
            if (!name.endsWith(".jsonl")) continue;
            const path = join(sessionDir, name);
            const entries = (await readFile(path, "utf8")).split("\n").filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
            const first = entries.find(e => e.type === "message" && e.message?.role === "user")?.message;
            const text = first?.content?.find?.(c => c.type === "text")?.text;
            const title = entries.filter(e => e.type === "session_info").at(-1)?.name ?? (library && typeof text === "string" ? decodeKnowledgeQuestion(text)?.question : text) ?? "Untitled conversation";
            sessions.push({ path, name: title.slice(0, 100), modified: (await stat(path)).mtimeMs });
          }
          respond({ sessions: sessions.sort((a, b) => b.modified - a.modified) }); return;
        }
        if (command.type === "extension_ui_response") {
          validateExtensionResponse(command, pendingUiRequests);
          child.stdin.write(`${JSON.stringify(command)}\n`);
          return;
        }
        if (!rpcCommands.has(command.type)) throw new Error("Unsupported command.");
        if (desktop && ordinaryBusy && ["switch_session", "new_session", "set_model"].includes(command.type)) throw new Error("请先完成或停止当前回复。");
        if (socket.isRetained && command.type === "abort" && command.sessionId !== currentSessionId) throw new Error("当前对话已切换。");
        if (command.type === "switch_session") requireSessionPath(sessionDir, await readdir(sessionDir), command.sessionPath);
        if (["switch_session", "new_session"].includes(command.type)) socket.changeScope?.();
        if (command.type === "prompt") {
          if (socket.isRetained) {
            if (typeof command.submission !== "string" || !/^[a-f0-9-]{36}$/.test(command.submission)) throw new Error("Missing submission identity.");
            const prior = submissions.get(command.submission);
            if (prior) {
              if (!prior.response) throw new Error("此消息已在提交中。");
              if (!prior.response.success) throw new Error(prior.response.error);
              respond(undefined);
              return;
            }
            if (ordinaryBusy) throw new Error("请先完成或停止当前回复。");
            const session = currentSession?.split("/").at(-1);
            const key = JSON.stringify([project, session]);
            if (activeOrdinary.size >= MAX_ACTIVE_ORDINARY || activeOrdinary.has(key)) throw new Error("此会话已有回复或已到达并行上限。");
            activeOrdinary.add(key);
            const record = { project, session, viewKind: desktopDialogue?.kind, draftId: draftIds.get(desktopDialogue), boot, started: Date.now() };
            const draft = !library && isBlankDialogue(desktopDialogue) ? desktopDialogue : undefined;
            const previousKey = draft && interruptedRecord?.session === session
              ? interruptedRecord?.previousKey : undefined;
            try { await runs.update(key, record, undefined, previousKey); }
            catch (error) { activeOrdinary.delete(key); throw error; }
            if (closed) {
              activeOrdinary.delete(key);
              await runs.update(key, null);
              return;
            }
            runKey = key;
            runRecord = record;
            if (draft) pendingDraft = { view: draft };
            if (interruptedRecord) socket.updateReady({ interrupted: false });
            interruptedRecord = undefined;
            submissions.set(command.submission, { rpcId: command.id });
            if (submissions.size > 128) submissions.delete(submissions.keys().next().value);
          }
          ordinaryBusy = true;
        }
        child.stdin.write(`${JSON.stringify(command)}\n`);
      } catch (error) { send("response", { id: command?.id, type: "response", command: command?.type ?? "parse", success: false, error: error.message }); }
    }).catch(error => send("error", { message: error.message }));
  });
  try {
    await initialization;
    if (closed) return;
    if (authed) await launch();
    else send("error", { message: "请输入工作区访问令牌后重新连接。" });
  } catch (error) {
    send("error", { message: error.message });
    socket.close(1011);
  }
}
if (desktop && (bindHost !== "127.0.0.1" || !authToken)) throw new Error("Desktop bridge requires a loopback bind and authentication.");
const stopDesktop = desktop ? desktopContinuity(wss, authToken, connectWorkspace) : undefined;
if (!desktop) wss.on("connection", connectWorkspace);
http.listen(port, bindHost, () => {
  if (desktop) console.log("LABPILOT_BRIDGE_PORT=" + http.address().port);
  else console.log(`LabPilot Agent bridge http://${bindHost}:${port}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  stopDesktop?.();
  companion?.close();
  for (const socket of wss.clients) socket.close();
  http.close();
});
