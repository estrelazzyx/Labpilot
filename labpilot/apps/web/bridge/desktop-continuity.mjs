import { EventEmitter } from "node:events";
import { WebSocket } from "ws";

const MAX_CONNECTIONS = 8;
const MAX_LISTENERS = 4;
const MAX_PENDING = 256;
const RETAIN_MS = 5 * 60_000;
const readCommands = new Set(["get_state", "get_messages"]);

export function desktopContinuity(server, token, connect) {
  const sessions = new Map();
  const responsive = new WeakSet();
  const heartbeat = setInterval(() => {
    for (const socket of server.clients) {
      if (!responsive.delete(socket)) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
  }, 15_000);
  heartbeat.unref();
  const shutdown = () => {
    clearInterval(heartbeat);
    for (const session of sessions.values()) session.close();
  };
  server.on("connection", socket => {
    responsive.add(socket);
    socket.on("pong", () => responsive.add(socket));
    const handshake = setTimeout(() => socket.close(1008, "Authentication required."), 5000);
    handshake.unref();
    socket.once("close", () => clearTimeout(handshake));
    socket.once("message", raw => {
      clearTimeout(handshake);
      let auth;
      try { auth = JSON.parse(String(raw)); } catch { /* Reject malformed authentication. */ }
      if (auth?.type !== "auth" || auth.token !== token) {
        socket.close(1008, "Authentication required.");
        return;
      }
      if (auth.resume === undefined) {
        connect(socket);
        socket.emit("message", raw);
        return;
      }
      const key = auth.resume;
      if (typeof key !== "string" || !/^[a-f0-9-]{36}$/.test(key)) {
        socket.close(1008, "Invalid workspace connection.");
        return;
      }
      let session = sessions.get(key);
      if (!session) {
        if (auth.observe !== undefined) {
          socket.close(1008, "No matching workspace connection.");
          return;
        }
        if (sessions.size >= MAX_CONNECTIONS) {
          socket.close(1013, "Too many open workspace connections.");
          return;
        }
        session = new RetainedSocket(() => sessions.delete(key));
        sessions.set(key, session);
        session.attach(socket);
        connect(session);
        session.emit("message", raw);
        return;
      }
      const observer = auth.observe !== undefined;
      if ((observer && (!session.scope || auth.observe?.project !== session.scope.project ||
        auth.observe?.sessionId !== session.scope.sessionId)) || (!observer && session.owner)) {
        socket.close(1008, "Workspace or conversation changed.");
        return;
      }
      session.attach(socket, observer);
    });
  });
  return shutdown;
}

class RetainedSocket extends EventEmitter {
  clients = new Set();
  pending = new Map();
  serial = 0;
  readyState = WebSocket.OPEN;
  isRetained = true;

  constructor(release) {
    super();
    this.release = release;
  }

  attach(socket, observer = false) {
    if (this.clients.size >= MAX_LISTENERS) {
      socket.close(1013, "Too many workspace listeners.");
      return;
    }
    clearTimeout(this.expiry);
    this.clients.add(socket);
    if (!observer) this.owner = socket;
    socket.on("message", raw => this.receive(socket, raw));
    socket.on("close", () => {
      this.clients.delete(socket);
      for (const [id, pending] of this.pending) if (pending.socket === socket) this.pending.delete(id);
      if (this.owner === socket) {
        this.owner = undefined;
        this.emit("owner_lost");
      }
      if (this.clients.size === 0) {
        this.scheduleExpiry();
      }
    });
    if (this.ready) this.deliver(socket, this.ready);
  }

  scheduleExpiry() {
    if (this.readyState !== WebSocket.OPEN || this.clients.size !== 0) return;
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.emit("idle"), RETAIN_MS);
    this.expiry.unref();
  }

  changeScope() {
    this.scope = undefined;
    this.ready = undefined;
    for (const socket of this.clients) if (socket !== this.owner) socket.terminate();
  }

  accepts(command) {
    if (command.type === "auth") return this.readyState === WebSocket.OPEN;
    if (command.type === "extension_ui_response") return Boolean(this.owner);
    const pending = this.pending.get(command.id);
    return Boolean(pending && (pending.socket === this.owner || readCommands.has(command.type)));
  }

  receive(socket, raw) {
    let command;
    try { command = JSON.parse(String(raw)); } catch { return; }
    if (typeof command?.type !== "string" || command.type === "auth") return;
    if (socket !== this.owner && !readCommands.has(command.type)) {
      this.deliver(socket, JSON.stringify({ kind: "response", payload: {
        id: command.id, type: "response", command: command.type, success: false, error: "此连接仅可查看回复。",
      } }));
      return;
    }
    if (command.type !== "extension_ui_response") {
      if (this.pending.size >= MAX_PENDING) {
        socket.close(1013, "Too many outstanding requests.");
        return;
      }
      const id = "workspace-" + ++this.serial;
      this.pending.set(id, { socket, original: command.id });
      command.id = id;
    }
    this.emit("message", JSON.stringify(command));
  }

  get bufferedAmount() { return this.owner?.bufferedAmount ?? 0; }

  deliver(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 2 * 1024 * 1024) {
      socket.terminate();
      return;
    }
    socket.send(message);
  }

  updateReady(fields) {
    if (!this.ready) return;
    const ready = JSON.parse(this.ready);
    Object.assign(ready.payload, fields);
    this.ready = JSON.stringify(ready);
  }

  send(message) {
    const { kind, payload } = JSON.parse(message);
    if (kind === "ready") this.ready = message;
    if (kind === "event" && payload.type === "desktop_view") {
      this.updateReady({
        desktopView: payload.desktopView, desktopDialogue: payload.desktopDialogue, desktopTeam: payload.desktopTeam,
      });
    }
    if (kind === "response") {
      const target = this.pending.get(payload.id);
      this.pending.delete(payload.id);
      if (target) this.deliver(target.socket, JSON.stringify({ kind, payload: { ...payload, id: target.original } }));
      return;
    }
    if (kind === "event" && (payload.type === "extension_ui_request" || payload.type.startsWith("terminal_"))) {
      if (this.owner) this.deliver(this.owner, message);
      return;
    }
    for (const socket of this.clients) this.deliver(socket, message);
  }

  close(code = 1001) {
    if (this.readyState !== WebSocket.OPEN) return;
    this.readyState = WebSocket.CLOSED;
    clearTimeout(this.expiry);
    this.release();
    for (const socket of this.clients) socket.close(code);
    this.emit("close");
  }
}
