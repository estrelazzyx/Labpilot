const el = id => document.getElementById(id);
const labels = { start: "启动任务", pause: "暂停任务", resume: "继续任务" };
const states = { idle: "尚无此模板的活动任务", desktop_busy: "电脑上另有任务，请在电脑查看", queued: "已排队",
  planning: "正在规划", running: "执行中", waiting: "等待依赖", reviewing: "正在审查", reworking: "正在修订",
  summarizing: "正在汇报", paused: "已暂停", interrupted: "已中断", failed: "失败 · 请到电脑查看详情",
  completed: "已完成", partial: "部分完成", cancelled: "已取消" };
const tokens = new Map([["查看状态", "status"], ["状态", "status"], ...Object.entries(labels).flatMap(([key, value]) => [[value, key], [value.slice(0, 2), key]])]);
let paired = false;
let approval;
let busy = false;
let polling = false;
let reachable = false;
let shownActions = [];
let nextPollAt = 0;
let syncOrder = 0;
const activeStates = new Set(["queued", "planning", "running", "reviewing", "reworking", "summarizing"]);
const syncDelay = status => activeStates.has(status) ? 6000 : 15_000;
const localTime = value => new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(value);

async function api(op, fields = {}) {
  let response;
  let data;
  try {
    response = await fetch("/api/companion", { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(6000),
      headers: { "content-type": "application/json" }, body: JSON.stringify({ op, ...fields }) });
    data = await response.json();
  } catch {
    markOffline();
    throw new Error(op === "confirm" ? "确认结果未收到。恢复连接后请先核对回执和进度。" : "暂时连不上电脑，正在等待连接恢复。");
  }
  if (!response.ok) {
    if (response.status === 401) showPairing(paired || Boolean(el("receipt").textContent));
    throw new Error(data.error);
  }
  return data;
}

function showPairing(expired = false) {
  syncOrder++;
  paired = false;
  reachable = true;
  el("connection").textContent = expired ? "配对已失效" : "未配对";
  el("pairing").hidden = false;
  for (const id of ["task", "chat", "ask"]) el(id).hidden = true;
  el("messages").replaceChildren();
  el("title").textContent = "";
  el("receipt").textContent = "";
  el("receipt").hidden = true;
  el("sync-time").textContent = "";
  el("command").value = "";
  approval = undefined;
  el("requirements").textContent = "";
  el("confirm").close();
}

function add(text, sender = "assistant") {
  const line = document.createElement("li");
  line.dataset.sender = sender;
  line.textContent = text;
  const messages = el("messages");
  messages.append(line);
  if (messages.children.length > 8) messages.firstChild.remove();
  messages.scrollTop = messages.scrollHeight;
}

function render(data) {
  if (!paired) add("可以查看状态，或按电脑授权启动、暂停、继续任务。");
  paired = true;
  reachable = true;
  el("notice").textContent = "";
  el("connection").textContent = "已配对" + (data.deviceAlias ? " · " + data.deviceAlias : "");
  el("pairing").hidden = true;
  for (const id of ["task", "chat", "ask"]) el(id).hidden = false;
  el("title").textContent = data.title + " · v" + data.revision;
  el("state").textContent = (states[data.status] ?? "任务处理中") +
    (data.progress?.total ? " · " + data.progress.done + "/" + data.progress.total + " 步完成" : "") +
    (data.progress?.waiting ? " · " + data.progress.waiting + " 步等待" : "");
  const sync = el("sync-time");
  sync.textContent = Number.isFinite(data.syncedAt) ? "最近同步 " + localTime(data.syncedAt) : "";
  nextPollAt = Date.now() + syncDelay(data.status);
  const receipt = el("receipt");
  receipt.hidden = !data.receipt;
  receipt.textContent = data.receipt ? "最近回执 · " + labels[data.receipt.action] + " · " +
    (data.receipt.outcome === "accepted" ? "已受理" : "未受理") + " · " + localTime(data.receipt.at) : "";
  shownActions = data.actions;
  updateActions();
}

function markOffline() {
  syncOrder++;
  reachable = false;
  nextPollAt = Date.now() + 10_000;
  el("connection").textContent = "连接中断";
  if (paired) {
    const receipt = el("receipt");
    if (receipt.textContent && !receipt.textContent.includes("上次连接")) receipt.textContent += "（上次连接）";
    const sync = el("sync-time");
    if (sync.textContent && !sync.textContent.includes("已陈旧")) sync.textContent += " · 已陈旧";
    const state = el("state");
    if (!state.textContent.includes("上次连接")) state.textContent += "（上次连接）";
    updateActions();
  }
  if (approval) {
    approval = undefined;
    el("requirements").textContent = "";
    el("confirm").close();
  }
}

function updateActions() {
  const actions = el("actions");
  const options = ["status", ...(reachable ? shownActions : [])];
  const next = options.join(",");
  if (actions.dataset.operations === next) return;
  actions.dataset.operations = next;
  actions.replaceChildren();
  for (const action of options) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = labels[action] ?? "查看状态";
    button.addEventListener("click", () => void operation(action));
    actions.append(button);
  }
}

async function refresh() {
  const order = ++syncOrder;
  const status = await api("status");
  if (order === syncOrder) render(status);
}
function showError(error) { el("notice").textContent = error.message; }
async function operation(action) {
  if (busy || approval) return;
  if (!reachable && action !== "status") { showError(new Error("电脑暂未连接，请先刷新状态。")); return; }
  busy = true;
  try {
    if (action === "status") { await refresh(); add(el("state").textContent); return; }
    const next = await api("preview", { action });
    approval = next.confirmation;
    el("confirm-title").textContent = "确认" + labels[action] + "？";
    el("confirm-copy").textContent = next.title + " · v" + next.revision;
    el("requirements").textContent = next.requirements ?? "";
    el("requirements").hidden = !next.requirements;
    el("confirm").showModal();
  } catch (error) { showError(error); }
  finally { busy = false; }
}

el("pair-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  try { await api("pair", { code: el("code").value.trim() }); await refresh(); }
  catch (error) { showError(error); }
  finally { el("code").value = ""; busy = false; }
});
el("ask").addEventListener("submit", event => {
  event.preventDefault();
  const input = el("command");
  const action = tokens.get(input.value.trim().replace(/[。！？?!]$/, ""));
  input.value = "";
  if (!action) { add("可发送：查看状态、启动任务、暂停任务、继续任务。"); return; }
  add(labels[action] ?? "查看状态", "you");
  void operation(action);
});
function discardPreview() {
  const discarded = approval;
  approval = undefined;
  el("requirements").textContent = "";
  el("confirm").close();
  if (discarded) void api("cancel_preview", { confirmation: discarded }).catch(showError);
}
el("cancel").addEventListener("click", discardPreview);
el("confirm").addEventListener("cancel", event => {
  event.preventDefault();
  if (!busy) discardPreview();
});
el("go").addEventListener("click", async () => {
  if (!approval || busy) return;
  const confirmation = approval;
  approval = undefined;
  busy = true;
  el("go").disabled = true;
  el("cancel").disabled = true;
  try {
    const response = await api("confirm", { confirmation });
    if (response.accepted) add("电脑已受理 " + labels[response.receipt.action] + "。");
    await refresh();
  } catch (error) { showError(error); }
  finally {
    el("confirm").close();
    el("requirements").textContent = "";
    el("go").disabled = false;
    el("cancel").disabled = false;
    busy = false;
  }
});
void refresh().catch(error => {
  if (!reachable) el("pairing").hidden = false;
  showError(error);
});
window.addEventListener("offline", markOffline);
window.addEventListener("online", () => { if (paired && !busy && !polling) void refresh().catch(showError); });
setInterval(async () => {
  if (!paired || busy || polling || document.hidden || Date.now() < nextPollAt) return;
  polling = true;
  try { await refresh(); }
  catch (error) { showError(error); }
  finally {
    polling = false;
    if (Date.now() >= nextPollAt) nextPollAt = Date.now() + 15_000;
  }
}, 1000);
