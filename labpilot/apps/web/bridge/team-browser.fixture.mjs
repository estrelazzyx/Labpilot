import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { companionTestProxy } from "./companion-tls.fixture.mjs";
import { KnowledgeStore } from "./knowledge.mjs";
export async function runTeamBrowser({ fixtureName, captures, onModel, exercise, appearance = "light", appDist, observeSockets = false, allowOrdinaryTools = false, secondProject = false, alternateMockRoutes = false, companion = false, companionStandardPorts = false, companionTls = false, baselineWeb, emptyModels = false, singleTransport, onMockRequest, prepareStorage }) {
  const web = fileURLToPath(new URL("../", import.meta.url));
  const fixture = await mkdtemp(join(tmpdir(), "labpilot-" + fixtureName + "-"));
  const project = join(fixture, "project");
  const otherProject = join(fixture, "other-project");
  const pi = join(fixture, "pi");
  const storage = join(fixture, "bridge");
  const profile = join(fixture, "chromium");
  const staticDir = join(fixture, "web");
  const backup = join(fixture, "pre-upgrade-bridge");
  const token = "local-role-ui-fixture-token";
  const processes = [];
  let browserSocket;
  let debuggerSocket;
  let tlsProxy;
  const pageSockets = [];

  const model = createServer(async (req, res) => {
    onMockRequest?.(req.url);
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (alternateMockRoutes) assert.match(req.url, /^\/[ab]\/v1\/chat\/completions$/);
      else assert.equal(req.url, "/v1/chat/completions");
      if (!allowOrdinaryTools || body.messages.some(item => item.role === "system" && String(item.content).includes("Phase: TEAM_"))) {
        assert.equal(body.tools?.length ?? 0, 0);
      }
      const delivery = await onModel(body, req.url);
      if (delivery?.fixtureDisconnect) return req.socket.destroy();
      if (delivery?.fixtureRedirect) {
        res.writeHead(307, { location: delivery.fixtureRedirect });
        return res.end();
      }
      if (delivery?.fixtureErrorStatus) {
        res.writeHead(delivery.fixtureErrorStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Local mock connection rejected", type: "fixture" } }));
        return;
      }
      if (body.stream === false) {
        assert.equal(req.headers.authorization, undefined);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: typeof delivery === "string" ? delivery : JSON.stringify(delivery) } }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const frame = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
        id: "local-role-case", object: "chat.completion.chunk", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      frame({ role: "assistant", content: typeof delivery === "string" ? delivery : JSON.stringify(delivery) });
      frame({}, "stop");
      res.end("data: [DONE]\n\n");
    } catch (error) {
      logs += String(error) + "\n";
      if (!res.headersSent) res.writeHead(500);
      res.end("Local fixture assertion failed");
    }
  });

  async function until(probe, description) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const value = await probe();
      if (value) return value;
      await delay(60);
    }
    throw new Error(description);
  }

  let logs = "";
  function launch(command, args, options) {
    const process = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    processes.push(process);
    process.on("error", error => { logs += error.message + "\n"; });
    process.stdout.on("data", chunk => { logs += chunk; });
    process.stderr.on("data", chunk => { logs += chunk; });
    return process;
  }

  try {
    await Promise.all([mkdir(project), mkdir(pi), mkdir(storage), ...(secondProject ? [mkdir(otherProject)] : [])]);
    await prepareStorage?.({ storage, project, pi });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const provider = name => ({
      baseUrl: "http://127.0.0.1:" + model.address().port + (alternateMockRoutes ? "/" + name : "") + "/v1", api: "openai-completions",
      apiKey: "fixture-only", authHeader: true,
      models: [{ id: "fixture-" + name, name: alternateMockRoutes ? "同名模型" : "模拟模型 " + name.toUpperCase(), input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
    });
    if (!emptyModels) await writeFile(join(pi, "models.json"), JSON.stringify({ providers: { "local-a": provider("a"), "local-b": provider("b") } }));
    await writeFile(join(storage, "desktop-view.json"), JSON.stringify({ kind: emptyModels ? "project" : "team_home", project }));
    const socketFixture = observeSockets ? `(() => {
      const NativeSocket = WebSocket;
      const sockets = new Set();
      const state = { opens: 0, commands: [], disconnect() { for (const socket of sockets) socket.close(); } };
      window.__labpilotTestSockets = state;
      window.WebSocket = class extends NativeSocket {
        constructor(...args) {
          super(...args);
          sockets.add(this);
          this.addEventListener("open", () => state.opens++);
          this.addEventListener("close", () => sockets.delete(this));
        }
        send(value) {
          try { state.commands.push(JSON.parse(value).type); } catch {}
          return super.send(value);
        }
      };
    })()` : "";
    await mkdir(staticDir);
    await writeFile(join(staticDir, "desktop-fixture.js"), "window.labpilotDesktop = { token: " + JSON.stringify(token) + ", appearance: " + JSON.stringify(appearance) + " };\n" + socketFixture);
    const installAssets = async (directory = web) => {
      await cp(appDist ?? join(directory, "dist"), staticDir, { recursive: true });
      const indexFile = join(staticDir, "index.html");
      const html = await readFile(indexFile, "utf8");
      await writeFile(indexFile, html.replace("<head>", '<head><script src="/desktop-fixture.js"></script>'));
    };
    await installAssets(baselineWeb);
    let companionPort;
    let companionUiPort;
    if (companion) {
      if (companionStandardPorts) companionPort = 8799;
      else {
        const reservation = createServer().listen(0, "127.0.0.1");
        await once(reservation, "listening");
        companionPort = reservation.address().port;
        await new Promise(resolve => reservation.close(resolve));
      }
      launch(process.execPath, ["companion/serve-ui.mjs"], { cwd: web, env: {
        PATH: process.env.PATH, COMPANION_UI_LOCAL: "1", COMPANION_UI_PORT: companionStandardPorts ? "8789" : "0",
      } });
      companionUiPort = await until(() => /Companion UI port ([0-9]+)/.exec(logs)?.[1], "Companion UI process did not start");
    }
    if (companionTls) tlsProxy = await companionTestProxy(fixture, companionPort);
    const launchBridge = (port, directory = web) => launch(process.execPath, ["bridge/server.mjs"], { cwd: directory, env: {
      PATH: process.env.PATH, HOME: fixture, TMPDIR: fixture, PI_CODING_AGENT_DIR: pi, PI_PROJECT_ROOTS: secondProject ? [project, otherProject].join(";") : project,
      LABPILOT_AGENT_DATA: storage, LABPILOT_STATIC_DIR: staticDir,
      LABPILOT_DESKTOP: "1", LABPILOT_DESKTOP_FIXTURE: "1", LABPILOT_AUTH_TOKEN: token, LABPILOT_AGENT_BRIDGE_PORT: port,
      ...(singleTransport ? { LABPILOT_MATERIAL_SINGLE_TRANSPORT: JSON.stringify({
        ...singleTransport, url: "http://127.0.0.1:" + model.address().port + "/v1/chat/completions",
      }) } : {}),
      ...(companion ? { LABPILOT_COMPANION_FIXTURE_PORT: String(companionPort), LABPILOT_COMPANION_FIXTURE_UI_PORT: companionUiPort } : {}),
      ...(process.env.LABPILOT_TEST_RPC_ENTRY ? { PI_RPC_ENTRY: process.env.LABPILOT_TEST_RPC_ENTRY } : {}),
    } });
    let bridge = launchBridge("0", baselineWeb);
    const port = await until(() => /LABPILOT_BRIDGE_PORT=(\d+)/.exec(logs)?.[1], "Bridge did not launch");
    assert.equal(bridge.exitCode, null);
    const origin = "http://127.0.0.1:" + port;
    const restartBridge = async (action, targetWeb) => {
      const exited = once(bridge, "exit");
      bridge.kill("SIGKILL");
      await exited;
      if (action === "upgrade") {
        await cp(storage, backup, { recursive: true });
        await installAssets();
      }
      if (action === "restore") {
        await rm(storage, { recursive: true, force: true });
        await cp(backup, storage, { recursive: true });
        await installAssets(baselineWeb);
      }
      if (action === "switch") await installAssets(targetWeb);
      bridge = launchBridge(port, action === "restore" ? baselineWeb : action === "switch" ? targetWeb : undefined);
      await until(async () => fetch(origin + "/bridge/health").then(response => response.ok, () => false), "Bridge did not restart");
    };
    launch(process.env.LABPILOT_TEST_CHROMIUM ?? "chromium", ["--headless", "--no-sandbox", "--no-first-run",
      "--disable-background-networking", "--disable-dev-shm-usage", "--disable-component-update", "--no-proxy-server", "--remote-debugging-port=0",
      "--window-size=1380,960", "--user-data-dir=" + profile, ...(tlsProxy?.browserArgs ?? []), "about:blank"],
      tlsProxy ? { env: { ...process.env, HOME: tlsProxy.home } } : undefined);
    const debuggerPort = await until(async () =>
      /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1] ||
      (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0],
    "Chromium did not launch");
    const [page] = await fetch("http://127.0.0.1:" + debuggerPort + "/json/list").then(response => response.json());
    let sequence = 0;
    const pending = new Map();
    const onPageMessage = raw => {
      const result = JSON.parse(raw);
      if (result.method === "Runtime.exceptionThrown") logs += String(result.params.exceptionDetails.exception?.description) + "\n";
      if (result.method === "Network.loadingFailed") logs += result.params.errorText + "\n";
      if (result.method?.startsWith("Network.webSocketFrame") && result.params.response?.payloadData?.includes("team_")) {
        const wire = JSON.parse(result.params.response.payloadData);
        if (/^team_(?:memory|handoff)/.test(wire.type || wire.payload?.command)) logs += JSON.stringify({ method: result.method, command: wire.type || wire.payload?.command,
          success: wire.payload?.success, error: wire.payload?.error }) + "\n";
      }
      const request = pending.get(result.id);
      if (!request) return;
      pending.delete(result.id);
      if (result.error) request.reject(new Error(result.error.message));
      else request.resolve(result.result);
    };
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      browserSocket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const response = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      return response.result.value;
    };
    const connectPage = async url => {
      const sock = new WebSocket(url);
      pageSockets.push(sock);
      await once(sock, "open");
      sock.on("message", onPageMessage);
      browserSocket = sock;
      await cdp("Runtime.enable");
      await cdp("Network.enable");
      return sock;
    };
    const desktopPage = await connectPage(page.webSocketDebuggerUrl);
    const openMobileContext = async () => {
      if (!debuggerSocket) {
        const version = await fetch("http://127.0.0.1:" + debuggerPort + "/json/version").then(response => response.json());
        debuggerSocket = new WebSocket(version.webSocketDebuggerUrl);
        await once(debuggerSocket, "open");
        debuggerSocket.on("message", onPageMessage);
      }
      const previous = browserSocket;
      browserSocket = debuggerSocket;
      let targetId;
      try {
        const context = await cdp("Target.createBrowserContext");
        ({ targetId } = await cdp("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId }));
      } finally { browserSocket = previous; }
      const target = await until(async () => {
        const pages = await fetch("http://127.0.0.1:" + debuggerPort + "/json/list").then(response => response.json());
        return pages.find(page => page.id === targetId);
      }, "New mobile context was not available to CDP");
      const socket = await connectPage(target.webSocketDebuggerUrl);
      return () => { browserSocket = socket; };
    };
    const useDesktopPage = () => { browserSocket = desktopPage; };
    const navigation = await cdp("Page.navigate", { url: origin });
    assert.equal(navigation.errorText, undefined);
    const has = selector => evaluate("Boolean(document.querySelector(" + JSON.stringify(selector) + "))");
    const click = async selector => {
      const hit = await evaluate(`(async () => {
        const element = document.querySelector(${JSON.stringify(selector)});
        const before = element.getBoundingClientRect().top;
        element.scrollIntoView({ block: "center" });
        // Let scroll handlers and pending transcript updates settle before sampling the click point.
        if (!document.hidden && element.getBoundingClientRect().top !== before) await new Promise(requestAnimationFrame);
        const bounds = element.getBoundingClientRect();
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        const top = document.elementFromPoint(x, y);
        return { x, y, clickable: Boolean(top && element.contains(top)) && !element.disabled, top: top?.outerHTML.slice(0, 200) };
      })()`);
      assert.ok(hit.clickable, selector + " is obstructed or disabled: " + JSON.stringify(hit));
      const { x, y } = hit;
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    };
    const select = (selector, value) => evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const capture = async name => {
      if (!captures) return;
      await evaluate("document.fonts.ready.then(() => true)");
      const { data } = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(join(captures, name + ".png"), Buffer.from(data, "base64"));
    };
    const input = (selector, value) => evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const seedKnowledge = (name, text) => {
      const store = new KnowledgeStore(storage);
      try {
        const [library] = store.list(project);
        assert.ok(library, "Synthetic team library was not installed");
        return store.import(project, library.id, name, text);
      } finally { store.close(); }
    };
    await exercise({ cdp, evaluate, has, click, select, input, capture, until, origin, seedKnowledge, restartBridge, openMobileContext, useDesktopPage, companionAddress: tlsProxy?.address ?? (companionPort ? "http://127.0.0.1:" + companionPort : undefined),
      mobileHttp: tlsProxy?.client ?? ((path, options) => fetch("http://127.0.0.1:" + companionPort + path, options)) });
  } catch (error) {
    throw new Error(String(error) + "\n" + logs.slice(-2600), { cause: error });
  } finally {
    for (const socket of pageSockets) socket.close();
    debuggerSocket?.close();
    for (const child of processes) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    for (const child of processes) if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([once(child, "exit"), delay(2500)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    tlsProxy?.close();
    model.closeAllConnections();
    model.close();
    await rm(fixture, { recursive: true, force: true, maxRetries: 5 });
  }
}
