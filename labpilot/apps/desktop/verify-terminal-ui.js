const until = async (predicate, reason) => {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(reason);
};
const named = label => document.querySelector('button[aria-label="' + label + '"]');
const button = (text, root = document) => [...(root?.querySelectorAll("button") ?? [])].find(item => item.textContent.trim() === text);
const panel = () => document.querySelector(".terminal-panel");
const terminalText = () => panel()?.querySelector(".xterm-rows")?.textContent ?? "";
const run = async (command, answer) => {
  const field = panel().querySelector(".xterm-helper-textarea");
  const data = new DataTransfer();
  data.setData("text/plain", command + "\r");
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  await until(() => terminalText().includes(answer), "PTY did not display command output: " + answer + " | " + terminalText().slice(-300));
};
const ready = () => document.querySelector(".desktop-spaces button:not([disabled])");
await until(() => named("打开终端") && ready(), "Desktop did not connect");
if (mode === "terminal-baseline") {
  if (stage === "baseline-blocked") {
    named("打开终端").click();
    await until(() => button("启动终端", panel())?.disabled && panel().textContent.includes("完全访问"),
      "0.10 failed to reproduce the default terminal permission gate");
    return { defaultStartDisabled: true, panelOpened: true, requiresAgentFullAccess: true };
  }
  named("Permission mode").click();
  const full = () => [...document.querySelectorAll(".composer-options .dropdown button")].find(item => item.textContent.includes("完全访问"));
  await until(full, "0.10 permissions menu did not open");
  full().click();
  await until(() => !button("启动终端", panel())?.disabled, "0.10 start did not enable even after its required permission step");
  button("启动终端", panel()).click();
  await until(() => panel()?.querySelector("[role=status]")?.textContent.includes("运行中"), "0.10 packaged PTY did not start");
  await run("printf 'BASELINE_%s\\n' 'PTY_011'", "BASELINE_PTY_011");
  return { packagedPtyWorksWhenExplicitlyGranted: true };
}

const shell = () => panel()?.querySelector('[role="status"]')?.textContent;
const project = () => panel()?.querySelector(".terminal-toolbar code")?.title;
const start = async () => {
  await until(() => button("启动终端", panel()) && !button("启动终端", panel()).disabled, "Manual terminal was not startable");
  button("启动终端", panel()).click();
  await until(() => button("确认启动", panel()), "Manual terminal confirmation was missing");
  button("确认启动", panel()).click();
  await until(() => shell() === "运行中", "Manual terminal did not connect: " + (panel()?.textContent ?? ""));
};
const setTheme = async (label, mode) => {
  document.querySelector('.workspace-tools summary').click();
  button("外观", document.querySelector(".workspace-tool-list")).click();
  const appearance = () => document.querySelector('.settings-dialog[open] [aria-label="颜色模式"]');
  await until(appearance, "Appearance entry did not open");
  button(label, appearance()).click();
  await until(() => document.documentElement.dataset.appearance === mode && button(label, appearance())?.getAttribute("aria-pressed") === "true",
    "Appearance did not save: " + label);
  if (mode === "dark") {
    const settings = document.querySelector(".settings-dialog[open]");
    named("蓝色强调色").click();
    await until(() => document.documentElement.dataset.accent === "blue", "Blue accent did not apply");
    button("紧凑", settings).click();
    await until(() => document.documentElement.dataset.density === "compact", "Compact density did not apply");
    const field = settings.querySelector('input[aria-label="消息字号"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "19");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await until(() => document.documentElement.style.getPropertyValue("--message-font") === "19px",
      "Reading size did not apply");
  }
  button("返回工作区", document.querySelector(".settings-dialog[open]")).click();
  await until(() => !document.querySelector(".settings-dialog[open]"), "Appearance did not close");
};
const verifyState = async marker => {
  const expected = marker + "=" + window.labpilotVerifyShell;
  await run("printf '" + marker + "=%s:%s\\n' \"$LABPILOT_TEST_STATE\" \"$$\"", expected);
  return expected;
};
if (stage === "light") {
  await until(() => named("对话模型")?.textContent.includes("选择模型") && document.querySelector(".first-model-trigger"), "Expected zero configured models");
  if (!named("Permission mode")?.textContent.includes("只读")) throw new Error("The model was not read-only");
  named("打开终端").click();
  await start();
  await run("pwd -P", project());
  await run("export LABPILOT_TEST_STATE=LP011_KEEP; printf 'STATE-011=%s:%s\\n' \"$LABPILOT_TEST_STATE\" \"$$\"", "STATE-011=LP011_KEEP:");
  await until(() => /STATE-011=(LP011_KEEP:\d+)/.test(terminalText()), "Terminal did not report a shell PID");
  window.labpilotVerifyShell = terminalText().match(/STATE-011=(LP011_KEEP:\d+)/)[1];
  await setTheme("浅色", "light");
  const sample = await verifyState("LIGHT-011");
  if (!named("Permission mode")?.textContent.includes("只读")) throw new Error("Launching the shell expanded model permissions");
  return { noAvailableModels: true, permissionStillReadOnly: true, pwdMatchesProject: true, shell: sample, theme: panel().dataset.terminalTheme };
}
if (stage === "dark") {
  await setTheme("深色", "dark");
  named("收起终端")?.click();
  await until(() => named("展开终端") && panel().querySelector(".terminal-screen").hidden, "Terminal did not collapse");
  named("展开终端").click();
  await until(() => !panel().querySelector(".terminal-screen").hidden, "Terminal did not expand");
  return { shell: await verifyState("DARK-011"), theme: panel().dataset.terminalTheme };
}
if (stage === "narrow") {
  await setTheme("浅色", "light");
  const sample = await verifyState("NARROW-011");
  const composer = document.querySelector(".desktop-dialogue-surface .composer textarea");
  const box = composer.getBoundingClientRect();
  if (document.documentElement.scrollWidth > innerWidth + 1 || !composer.contains(document.elementFromPoint(box.left + 12, box.top + 12))) {
    throw new Error("Dock covered the ordinary composer or introduced horizontal overflow");
  }
  for (const selector of [".first-model-trigger", ".offline-example-trigger"]) {
    const action = document.querySelector(selector);
    if (!action) throw new Error("Missing launch action: " + selector);
    const option = action.getBoundingClientRect();
    for (const y of [option.top + 4, option.bottom - 4]) {
      if (!action.contains(document.elementFromPoint(option.left + option.width / 2, y))) {
        throw new Error("Dock obscured a launch action: " + selector);
      }
    }
  }
  await run("printf 'SIZE-011 '; stty size", "SIZE-011 ");
  await until(() => /SIZE-011 \d+ \d+/.test(terminalText()), "stty did not report the terminal dimensions");
  return { shell: sample, size: terminalText().match(/SIZE-011 \d+ \d+/)[0], width: innerWidth, height: innerHeight };
}
if (stage === "scope") {
  await setTheme("跟随系统", "system");
  if (document.documentElement.dataset.theme !== (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")) {
    throw new Error("System mode did not match the window's effective scheme");
  }
  await verifyState("SYSTEM-011");
  await setTheme("浅色", "light");
  named("关闭终端面板").click();
  await until(() => !panel(), "Terminal did not close");
  named("打开终端").click();
  await start();
  await run("printf 'REOPEN-011=%s\\n' \"${LABPILOT_TEST_STATE:-EMPTY}\"", "REOPEN-011=EMPTY");

  document.querySelector(".project-picker .workspace-name").click();
  const other = () => [...document.querySelectorAll(".project-popover button")].find(item => item.textContent.includes("第二项目-011"));
  await until(other, "Second authorized project was absent from the picker");
  other().click();
  await until(() => project()?.endsWith("/第二项目-011") && shell() === "已停止", "Project switch kept the old PTY or scope");
  await start();
  await run("pwd -P", project());
  await run("printf 'PROJECT-011=%s\\n' \"${LABPILOT_TEST_STATE:-EMPTY}\"", "PROJECT-011=EMPTY");
  window.labpilotVerifyDisconnect();
  await until(() => panel()?.textContent.includes("连接断开后终端已关闭"), "Disconnect did not show a terminal message");
  await until(() => ready() && shell() === "已停止", "Terminal reopened automatically or recovery did not settle");
  return { systemMatched: true, closeAndReopen: true, otherProject: true, shellIsolated: true, disconnectStopped: true };
}
if (stage === "restored") {
  if (document.documentElement.dataset.appearance !== "light" || document.documentElement.dataset.theme !== "light") {
    throw new Error("The explicit light appearance did not survive process restart");
  }
  const root = document.documentElement;
  if (root.dataset.accent !== "blue" || root.dataset.density !== "compact" ||
      root.style.getPropertyValue("--message-font") !== "19px") {
    throw new Error("Reading preferences did not survive the native app restart");
  }
  if (panel()) throw new Error("The old terminal was opened on restart");
  return { persistedLight: true, persistedReading: true, shellNotRestored: true };
}
if (stage === "team-empty") {
  named("关闭终端面板").click();
  const space = name => document.querySelector('.desktop-spaces button[aria-label="' + name + '"]');
  space("团队").click();
  const empty = () => document.querySelector(".desktop-team-surface:not([hidden]) .team-empty");
  await until(() => empty()?.querySelector("h2")?.textContent === "开始团队会话", "Team empty state did not open");
  if (empty().querySelector(".team-compose, .desktop-team-inspector") ||
    document.querySelector(".desktop-dialogue-surface:not([hidden])")) throw new Error("Team empty state leaked other tools");
  named("打开终端").click();
  await start();
  await run("printf 'TEAM_SCOPE-%s\\n' '012'", "TEAM_SCOPE-012");
  named("关闭终端面板").click();
  await until(() => !panel(), "Team terminal did not close");
  space("普通对话").click();
  await until(() => document.querySelector(".desktop-dialogue-surface:not([hidden]) .first-model-trigger") &&
    !document.querySelector(".desktop-team-surface:not([hidden])"), "Ordinary dialogue was not independent");
  space("团队").click();
  await until(empty, "Could not return to the empty Team workspace");
  return { emptyTeam: true, manualTerminalFromTeam: true, ordinarySeparate: true };
}
throw new Error("Unknown terminal test stage");
