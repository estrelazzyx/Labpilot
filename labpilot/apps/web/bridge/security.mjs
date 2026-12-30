export const rpcCommands = new Set([
  "get_state",
  "get_messages",
  "get_available_models",
  "get_available_thinking_levels",
  "get_session_stats",
  "get_commands",
  "new_session",
  "switch_session",
  "set_session_name",
  "prompt",
  "steer",
  "follow_up",
  "abort",
  "set_model",
  "set_thinking_level",
  "set_permission",
  "get_model_settings",
  "save_model_provider",
  "delete_model_provider",
  "get_usage_stats",
  "add_project",
  "create_project",
]);

export function acceptsWebSocketRequest(origin, host, port, allowedOrigins) {
  const validOrigins = new Set(allowedOrigins ?? [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    `http://127.0.0.1:${port}`,
  ]);
  return (
    (!origin || validOrigins.has(origin)) &&
    /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? "")
  );
}

export function requireAbsolutePath(path) {
  const trimmed = typeof path === "string" ? path.trim() : "";
  if (!trimmed) {
    throw new Error("Project path is required.");
  }
  if (!trimmed.startsWith("/")) {
    throw new Error("Project path must be an absolute path.");
  }
  return trimmed;
}

export function requireConfiguredProject(projects, path) {
  if (typeof path !== "string" || !projects.includes(path)) {
    throw new Error("Project is not configured in PI_PROJECT_ROOTS.");
  }
  return path;
}

export function requireSessionPath(sessionDir, entries, sessionPath) {
  if (
    typeof sessionPath !== "string" ||
    !entries.some(
      name => name.endsWith(".jsonl") && `${sessionDir}/${name}` === sessionPath,
    )
  ) {
    throw new Error("Session is outside this project.");
  }
}

export function validateExtensionResponse(command, pendingUiRequests) {
  if (
    typeof command.id !== "string" ||
    !pendingUiRequests.has(command.id)
  ) {
    throw new Error("No matching UI request is pending.");
  }
  const responseKeys = ["confirmed", "value", "cancelled"].filter(
    key => key in command,
  );
  if (responseKeys.length !== 1) {
    throw new Error("Invalid UI response.");
  }
  if (
    ("confirmed" in command && typeof command.confirmed !== "boolean") ||
    ("value" in command && typeof command.value !== "string") ||
    ("cancelled" in command && command.cancelled !== true)
  ) {
    throw new Error("Invalid UI response.");
  }
  pendingUiRequests.delete(command.id);
}

export function checkBridgeAuth(command, authed, authToken) {
  if (!authToken) return true;
  if (authed) return true;
  if (command && command.type === "auth" && command.token === authToken) {
    return true;
  }
  return false;
}
