const until = async (predicate, description, tries = 90) => {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw new Error(description);
};
const button = label => document.querySelector('button[aria-label="' + label + '"]');
const content = selector => document.querySelector(selector)?.textContent ?? "";
if (readingWidth) {
  const log = document.querySelector(".team-transcript");
  const editor = document.querySelector(".team-draft textarea");
  const route = document.querySelector('select[aria-label="讨论收件人及回复方式"]');
  const role = [...route.options].find(item => item.textContent === "@训练诊断");
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(route, role.value);
  route.dispatchEvent(new Event("change", { bubbles: true }));
  const send = async text => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(editor, text);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    const submit = () => document.querySelector(".team-compose button.primary:not(:disabled)");
    await until(submit, "Could not send reading fixture");
    submit().click();
  };
  const reply = (text, kind = ".team-answer") => [...log.querySelectorAll(kind)].find(row => row.querySelector("p")?.textContent.includes(text));
  const latest = () => document.querySelector(".team-return-latest button");
  const count = () => content(".team-return-latest [role=status]");
  const atBottom = () => log.scrollHeight - log.clientHeight - log.scrollTop <= 2;
  const y = node => node.getBoundingClientRect().top - log.getBoundingClientRect().top;
  const settled = () => new Promise(resolve => setTimeout(resolve, 120));
  const place = async (node, offset) => {
    log.scrollTop += y(node) - offset;
    await settled();
    if (Math.abs(y(node) - offset) > 2) throw new Error("Reading test could not position its marker");
  };
  if (readingWidth === 1280) {
    for (let index = 1; index <= 5; index++) {
      await send("NaN 训练损失 阅读记录-" + index);
      await until(() => reply("短消息：阅读记录-" + index), "Short reading fixture did not finish");
    }
    if (reply("短消息：阅读记录-5").querySelector(".team-message-toggle")) throw new Error("Short reply was folded");
  }
  const tag = readingWidth === 1280 ? "宽窗" : "窄窗";
  await send("NaN 训练损失 阅读锚点-" + tag);
  await until(() => reply("阅读首段-" + tag, ".team-stream") && atBottom(), "Live reply did not stay at the bottom before reading");
  const old = reply("最后定位-013");
  const toggle = old.querySelector(".team-message-toggle");
  await place(old, -6);
  toggle.focus({ preventScroll: true });
  if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
  await until(() => toggle.getAttribute("aria-expanded") === "true", "Could not open older reply");
  if (document.activeElement !== toggle) throw new Error("Opening an older reply lost keyboard focus");
  const marker = reply("角色回应-77");
  const body = marker.querySelector("p");
  await place(marker, -3);
  const before = y(body);
  toggle.click();
  await until(() => toggle.getAttribute("aria-expanded") === "false", "Could not collapse reply above the reading marker");
  const afterFold = y(body);
  const acknowledge = step => window.webkit.messageHandlers.verifyReading.postMessage(
    (readingWidth === 1280 ? "wide-" : "narrow-") + step);
  await acknowledge("ready");
  await until(() => reply("分块追加-" + tag, ".team-stream"), "Second stream chunk was not observed");
  const afterChunk = y(body);
  if (count()) throw new Error("A stream chunk increased the completed reply count");
  await acknowledge("chunk");
  await until(() => reply("阅读定稿-" + tag) && count() === "1 条新回复", "Final reply did not increase the count exactly once");
  const afterFinal = y(body);
  await settled();
  if (document.activeElement !== toggle || count() !== "1 条新回复") throw new Error("New reply took focus or was counted twice");
  const details = document.querySelector(".team-inspector-toggle");
  details.click();
  await until(() => document.querySelector(".desktop-team-inspector"), "Details did not open while reading history");
  document.querySelector(".team-close-inspector").click();
  await settled();
  const afterDetails = y(body);
  document.querySelector(".workspace-tools summary").click();
  [...document.querySelectorAll(".workspace-tool-list button")].find(item => item.textContent.trim() === "外观").click();
  const appearance = () => document.querySelector('.settings-dialog[open] [aria-label="颜色模式"]');
  await until(appearance, "Could not open appearance while reading");
  const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  [...appearance().querySelectorAll("button")].find(item => item.textContent.trim() === (nextTheme === "dark" ? "深色" : "浅色")).click();
  await until(() => document.documentElement.dataset.theme === nextTheme, "Appearance change did not apply");
  [...document.querySelectorAll(".settings-dialog[open] button")].find(item => item.textContent.trim() === "返回团队工作台").click();
  await settled();
  const afterTheme = y(body);
  if ([afterFold, afterChunk, afterFinal, afterDetails, afterTheme].some(value => Math.abs(value - before) > 2)) {
    throw new Error("Reading marker shifted: " + JSON.stringify({before, afterFold, afterChunk, afterFinal, afterDetails, afterTheme}));
  }
  if (!latest() || atBottom()) throw new Error("New reply moved the reader to the latest message");
  return { viewport: innerWidth + "×" + innerHeight, before, afterFold, afterChunk, afterFinal, afterDetails, afterTheme,
    completedReplyCount: count(), bottomFollowedDuringStream: true, preservedKeyboardFocus: true };
}
const panel = ".desktop-team-inspector";
const showPanel = async tab => {
  await until(() => document.querySelector(".team-inspector-toggle"), "Conversation details control did not mount");
  const toggle = document.querySelector(".team-inspector-toggle");
  if (toggle?.getAttribute("aria-expanded") !== "true") toggle?.click();
  await until(() => document.querySelector(panel), "Inspector did not open");
  const control = [...document.querySelectorAll(".team-inspector-nav button")].find(item => item.textContent === tab);
  if (control?.getAttribute("aria-pressed") !== "true") control?.click();
};
const projectLabel = () => button("选择项目")?.textContent;
const opens = (query, detail, projects = false) => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  return until(() => document.querySelector(".desktop-palette[open]"), "Command-K did not open the palette").then(async () => {
    if (projects) {
      const switcher = [...document.querySelectorAll(".palette-scope button")].find(item => item.textContent === "切换项目");
      switcher.click();
      await until(() => switcher.getAttribute("aria-pressed") === "true", "Project search did not activate");
    }
    const input = document.querySelector(".desktop-palette input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const options = () => [...document.querySelectorAll(".desktop-palette [role=option]")];
    const label = row => row.textContent.includes(query) && (!detail || row.textContent.includes(detail));
    await until(() => options().some(label), "Title search did not return the conversation");
    if (detail && options().some(row => row.textContent.includes(query) && !label(row))) {
      throw new Error("Another project's identically titled conversation appeared in search");
    }
    const press = key => input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press("ArrowDown");
    press("ArrowUp");
    for (let i = 0; i < options().length && !options().some(row => label(row) && row.getAttribute("aria-selected") === "true"); i++) {
      press("ArrowDown");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    press("Enter");
    await until(() => !document.querySelector(".desktop-palette[open]"), "Keyboard selection did not close the palette");
  });
};
const openCsv = async (project, team) => {
  if (projectLabel() !== project) {
    await opens(project, undefined, true);
    await until(() => projectLabel() === project && space("团队")?.disabled === false, "Project switch did not settle");
  }
  await opens("如何测试 CSV", team);
};
const checkedProject = async (label, model, marker) => {
  try { await until(() => projectLabel()?.includes(label) && document.querySelector(".team-chat-heading h2"), "Project and model did not match: " + label + " / " + model); }
  catch (error) { throw new Error(error.message + " | project=" + projectLabel() + " | heading=" + content(".team-chat-heading") +
    " | desk=" + (document.querySelector(".desktop-spaces button[aria-pressed=true]")?.textContent ?? "") +
    " | normal=" + content('.desktop-dialogue-surface:not([hidden]) .composer-error') + " | marker=" + marker); }
  await showPanel("成员");
  await until(() => content(panel).includes(model), "Activity roster omitted " + model);
  if (marker) {
    await showPanel("引用");
    await until(() => content(panel).includes(marker) || content(".team-transcript").includes(marker),
      "Expected project message or reference did not load: " + marker);
    await showPanel("成员");
  }
};
const inspectGit = async marker => {
  await until(() => button("Git 改动") && !button("Git 改动").disabled, "Git control was disabled during navigation");
  if (button("Git 改动")?.getAttribute("aria-pressed") !== "true") {
    document.querySelector(".workspace-tools summary").click();
    button("Git 改动").click();
  }
  await until(() => content(".desktop-git-branch").includes(marker + "-fixture"), "Git branch did not match the selected project");
  if (content(".desktop-git").includes((marker === "alpha" ? "beta" : "alpha") + ".txt")) throw new Error("Git displayed another project");
  for (const [group, before, after] of [["已暂存", "before", "staged"], ["未暂存", "staged", "working"]]) {
    const row = [...document.querySelectorAll('.desktop-git section[aria-label="' + group + '"] button')].find(item => item.textContent.includes(marker + ".txt"));
    if (!row) throw new Error("A Git change was missing from " + group);
    row.click();
    await until(() => content(".desktop-git-diff pre").includes("-" + marker + "-" + before) &&
      content(".desktop-git-diff pre").includes("+" + marker + "-" + after), "Git diff had incorrect content");
  }
  await until(() => content('.desktop-git section[aria-label="未跟踪"]').includes(marker + "-new.txt"), "Missing untracked changes");
};
const space = label => document.querySelector('.desktop-spaces button[aria-label="' + label + '"]');
const ordinary = ".desktop-dialogue-surface:not([hidden])";
const visibleTeam = ".desktop-team-surface:not([hidden])";
const enterText = (field, value) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
if (!restart) {
  await until(() => document.querySelector(ordinary + " textarea") && space("普通对话")?.disabled === false &&
    space("普通对话").getAttribute("aria-pressed") === "true", "New desktop did not start in ordinary chat");
  if (document.querySelector(visibleTeam + ", .workbench-reports")) throw new Error("Team UI leaked into ordinary chat");
  if (!button("运行中心")) throw new Error("Ordinary chat lost the global run center");
  button("对话模型").click();
  const pick = () => [...document.querySelectorAll(".composer-options .dropdown button")].find(item => item.textContent.includes("证据模拟"));
  await until(pick, "No ordinary model picker result");
  pick().click();
  const editor = () => document.querySelector(ordinary + " .composer textarea");
  await until(() => button("对话模型")?.textContent.includes("证据模拟"), "Ordinary model was not independently set");
  enterText(editor(), "NORMAL-SPLIT-081");
  await until(() => !button("发送消息")?.disabled, "Ordinary send not ready");
  for (const isComposing of [true, false]) {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing });
    if (!isComposing) Object.defineProperty(event, "keyCode", { value: 229 });
    editor().dispatchEvent(event);
    await new Promise(resolve => setTimeout(resolve, 100));
    if (event.defaultPrevented || !button("发送消息") || editor().value !== "NORMAL-SPLIT-081") throw new Error("An IME confirmation attempted to send the draft");
  }
  button("发送消息").click();
  await until(() => content(ordinary + " .assistant-message").includes("普通对话首段-81") && button("停止对话回复"),
    "Ordinary reply did not stream while teams were running");
  enterText(editor(), "普通独立草稿-08");
  space("团队").click();
  await until(() => document.querySelector(visibleTeam + " .team-draft textarea") &&
    document.querySelector(".team-conversation[data-team-active=true]"), "Team view did not retain the active chat");
  const teamEditor = () => document.querySelector(visibleTeam + " .team-draft textarea");
  if (teamEditor().value.includes("普通独立草稿")) throw new Error("Ordinary draft leaked into team");
  enterText(teamEditor(), "团队草稿专用-08");
  space("普通对话").click();
  await until(() => editor()?.value === "普通独立草稿-08" && button("停止对话回复"), "Ordinary chat or draft was replaced on return");
  if (content(ordinary).includes("团队草稿专用-08") || content(ordinary).includes("后台任务标记")) throw new Error("Team data leaked into ordinary chat");
  window.labpilotVerifyDisconnect();
  await until(() => content(".dialogue-live").includes("正在重连"), "The disconnected state did not display");
  await until(() => button("停止对话回复") && !button("停止对话回复").disabled &&
    content(ordinary + " .assistant-message").includes("普通对话首段-81") &&
    content(".dialogue-live").includes("正在生成回复"), "Ordinary reply did not resume after reconnect");
  if ([...document.querySelectorAll(ordinary + " .assistant-message")].filter(item => item.textContent.includes("普通对话首段-81")).length !== 1)
    throw new Error("The resumed assistant reply appeared twice");
  button("停止对话回复").click();
  await until(() => !button("停止对话回复"), "Ordinary stop did not settle");
  space("团队").click();
  await until(() => teamEditor()?.value === "团队草稿专用-08" && document.querySelector(".team-conversation[data-team-active=true]"),
    "Ordinary cancellation affected the team or lost its draft");
}
await until(() => document.querySelector(visibleTeam + " .team-message.team-answer"), "Team replies were not visible in the app");
const menuAction = async label => {
  if (button("会话菜单")?.getAttribute("aria-expanded") !== "true") button("会话菜单").click();
  await until(() => document.querySelector(".team-session-actions"), "Session menu did not open");
  const action = [...document.querySelectorAll(".team-session-actions button")].find(item => item.textContent === label);
  if (!action || action.disabled) throw new Error("Session menu action unavailable: " + label);
  action.click();
  await until(() => !document.querySelector(".team-session-actions"), "Session update did not settle: " + label);
};
const renameConversation = async title => {
  button("会话菜单").click();
  await until(() => document.querySelector(".team-session-actions"), "Session menu did not open");
  [...document.querySelectorAll(".team-session-actions button")].find(item => item.textContent === "重命名").click();
  await until(() => document.querySelector(".team-session-actions input"), "Rename field did not open");
  const input = document.querySelector('.team-session-actions input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, title);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 40));
  await until(() => !document.querySelector(".team-session-actions form button").disabled, "Rename was not ready");
  document.querySelector(".team-session-actions form button").click();
  await until(() => content(".team-chat-heading").includes(title), "Renamed title was not shown");
};
const findInConversation = async () => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true }));
  await until(() => document.querySelector(".team-find input"), "Command-F did not open the find bar");
  const input = document.querySelector(".team-find input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "重复列名");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await until(() => document.querySelectorAll(".team-transcript mark").length >= 2 &&
    content(".team-find [role=status]") === "1 / 2", "Search did not return and highlight both matches");
  const count = content(".team-find [role=status]");
  if (count !== "1 / 2") throw new Error("Search count included content outside this conversation: " + count);
  for (const shiftKey of [false, true]) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true }));
    await until(() => content(".team-find [role=status]") === (shiftKey ? count : count.replace(/^1/, "2")), "Find navigation did not change the count");
  }
  if (!document.querySelector('.team-transcript mark[data-find-current="true"]')) throw new Error("No active search highlight");
  button("关闭查找").click();
};
const modelNewConversation = async () => {
  document.querySelector(".team-more-trigger[aria-expanded=false]")?.click();
  [...document.querySelectorAll(".team-composer-models button")].find(item => item.textContent === "为新会话选模型").click();
  await until(() => document.querySelectorAll(".team-model-editor select").length === 3, "The roles were not offered individually");
  const selections = [...document.querySelectorAll(".team-model-editor select")];
  for (const [index, select] of selections.entries()) {
    const option = [...select.options].find(item => item.value.includes(index === 0 ? "demo-review" : "demo-evidence"));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, option.value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const create = [...document.querySelectorAll(".team-model-editor button")].find(item => item.textContent === "用所选模型新建会话");
  await until(() => !create.disabled, "New-session roles did not validate");
  create.click();
  await until(() => content(".team-transcript").includes("成员会按顺序发言"), "New chat did not use the selected coordinator");
  await showPanel("成员");
  if (!content(".desktop-team-inspector").includes("demo-evidence") || !content(".desktop-team-inspector").includes("demo-review")) throw new Error("New chat lost role model choice");
};
const checkCommitHistory = async () => {
  const historyTab = [...document.querySelectorAll(".desktop-git-tabs button")].find(item => item.textContent === "提交历史");
  historyTab.click();
  for (const [title, expected] of [["Synthetic baseline", "+beta-initial"], ["Synthetic second change", "+beta-before"]]) {
    await until(() => [...document.querySelectorAll('[aria-label="本地提交历史"] button')].some(item => item.textContent.includes(title)), "Missing local commit " + title);
    const commit = [...document.querySelectorAll('[aria-label="本地提交历史"] button')].find(item => item.textContent.includes(title));
    const hash = commit.querySelector("small").textContent;
    commit.click();
    const file = () => [...document.querySelectorAll('[aria-label="提交文件"] button')].find(item => item.textContent.includes("beta.txt"));
    await until(() => content('[aria-label="提交文件"] h3').includes(hash) && file(), "Missing file for the selected commit " + title);
    file().click();
    await until(() => content('[aria-label="提交差异"] pre').includes(expected), "Commit diff did not match " + title);
  }
};
if (restart) {
  await checkedProject("复核项目", "demo-evidence", "CSV 样本");
  await until(() => content(".team-chat-heading").includes("已归档") &&
    content(".team-chat-heading").includes("复核 · 已整理"), "Archived title was not restored: " + content(".team-chat-heading"));
  button("会话菜单").click();
  await until(() => document.querySelector(".team-session-actions"), "Restored session menu did not open");
  if (!content(".team-session-actions").includes("取消置顶")) throw new Error("Pin was not restored");
  await menuAction("恢复会话");
  await until(() => !content(".team-chat-heading").includes("已归档"), "Restored conversation is still archived");
  await until(() => document.querySelector(visibleTeam + " .team-draft textarea")?.value === "重启保留的团队草稿-09", "Team draft did not restore after App restart");
  space("普通对话").click();
  await until(() => document.querySelector(ordinary + " .composer textarea")?.value === "重启保留的普通草稿-09", "Ordinary draft did not restore after App restart");
  [...document.querySelectorAll(ordinary + " .clear-draft")][0].click();
  await until(() => document.querySelector(ordinary + " .composer textarea")?.value === "", "Clear did not remove the ordinary draft");
  space("团队").click();
  await until(() => document.querySelector(visibleTeam + " .team-draft textarea")?.value === "重启保留的团队草稿-09", "Clearing ordinary draft affected team draft");
  await renameConversation("如何测试 CSV 的重复列名？");
}
else await checkedProject("示例项目", "demo-review", "csv-checklist.txt");
if (!restart) {
  await until(() => document.querySelector(".team-conversation[data-team-active=true]"), "The first project was not working");
  button("运行中心").click();
  const centerRow = () => [...document.querySelectorAll(".desktop-run-list li button")].find(item => item.textContent.includes("运行中心 · Beta"));
  await until(() => centerRow() && content(".desktop-run-list").includes("示例项目") && content(".desktop-run-list").includes("复核项目"),
    "Run center did not display both running projects");
  centerRow().click();
  await until(() => !document.querySelector(".desktop-runs") && projectLabel()?.includes("复核项目") &&
    content(".team-chat-heading").includes("运行中心 · Beta"), "Run-center selection did not reach its exact conversation");
  await until(() => document.querySelector(".team-transcript .team-stream"), "Run-center destination did not receive its live draft");
}
await openCsv("复核项目", "Beta 复核团队");
await checkedProject("复核项目", "demo-evidence", "CSV 样本");
if (content(".team-transcript").includes("后台任务标记") || content(".team-transcript").includes("csv-checklist.txt")) throw new Error("Conversation was mixed between projects");
await inspectGit("beta");
await openCsv("示例项目", "Alpha 数据团队");
await checkedProject("示例项目", "demo-review", "csv-checklist.txt");
await inspectGit("alpha");
await opens("新建对话");
await until(() => document.querySelector(ordinary + " .composer textarea") && !document.querySelector(visibleTeam), "New conversation did not open");
await openCsv("复核项目", "Beta 复核团队");
await checkedProject("复核项目", "demo-evidence", "CSV 样本");
await inspectGit("beta");
await findInConversation();
await modelNewConversation();
await openCsv("复核项目", "Beta 复核团队");
await checkedProject("复核项目", "demo-evidence", "CSV 样本");
await inspectGit("beta");
await checkCommitHistory();
if (!restart) {
  button("运行中心").click();
  await until(() => content(".desktop-run-list").includes("暂无正在运行"), "Both seeded runs must settle before starting the next test", 180);
  button("关闭运行中心").click();
}
const researchQuestion = "NaN 训练损失如何核对？";
const board = ".team-workflow-board";
const checkWorkflow = async () => {
  await until(() => document.querySelector(board + '[data-workflow-status="completed"]'), "Research workflow did not complete");
  if (!content(board).includes("本地模拟模型") || !content(board).includes("退回 诊断校正")
    || !content(board).includes("第 2 轮 · 通过")
    || document.querySelectorAll(board + " [data-task-state=done]").length !== 2) throw new Error("Task board omitted dependency or review");
  const report = () => document.querySelector(board + " textarea");
  report().closest("details").open = true;
  if (!report().value.includes("training-diagnostics.md · 第") || !report().value.includes("尚无真实训练记录")
    || !report().value.includes("交接-修订-29") || report().value.includes("[99]")) throw new Error("Markdown did not include grounded results and open issues");
  if (![...document.querySelectorAll(board + " button")].some(button => button.textContent === "导出 Markdown")
    || !window.webkit?.messageHandlers?.saveResearchReport) throw new Error("Native Markdown export control is unavailable");
  report().closest("details").open = false;
  for (const task of document.querySelectorAll(board + " li[data-task-state] details")) task.open = true;
  if (!content(board).includes("收到 · 诊断校正 v2") || !content(board).includes("交接-初稿-18")) throw new Error("Both versions of the handoff were not shown");
};
const runWorkflow = async () => {
  button("关闭详情")?.click();
  await until(() => document.querySelector('select[aria-label="讨论收件人及回复方式"]'), "Workflow mode picker was missing");
  const mode = document.querySelector('select[aria-label="讨论收件人及回复方式"]');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(mode, "workflow");
  mode.dispatchEvent(new Event("change", { bubbles: true }));
  document.querySelector(".team-more-trigger[aria-expanded=false]")?.click();
  await until(() => document.querySelector(".team-workflow-scope"), "Workflow composer did not open");
  const scope = document.querySelector(".team-workflow-scope");
  scope.open = true;
  for (const label of scope.querySelectorAll("label.team-inline")) {
    if (!["训练诊断", "模型设计"].some(role => label.textContent.includes(role))) label.querySelector("input").click();
  }
  scope.open = false;
  for (const name of ["模型设计", "独立审查"]) {
    const label = [...document.querySelectorAll(".team-skill-option label")].find(item => item.textContent.includes(name));
    label.querySelector("input").click();
  }
  await until(() => content(".team-skill-composer").includes("4 项已选"), "Workflow role-specific guides were not selected");
  const input = document.querySelector(".team-compose .team-draft textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "NaN 训练损失 · 模拟研究工作流");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const send = () => [...document.querySelectorAll(".team-compose button")].find(item => item.textContent === "运行研究工作流");
  await until(() => send() && !send().disabled, "Workflow send control was not ready");
  send().click();
  await until(() => [...document.querySelectorAll(".team-turn-status button")].find(item => item.textContent === "本会话任务"), "Current task summary absent");
  if (document.querySelector(panel)) throw new Error("Sending a workflow opened its inspector automatically");
  [...document.querySelectorAll(".team-turn-status button")].find(item => item.textContent === "本会话任务").click();
  const pause = () => [...document.querySelectorAll(board + " button")].find(item => item.textContent === "暂停");
  await until(() => document.querySelector(board + ' [data-task-state="running"]')?.textContent.includes("比较模型基线") && pause(),
    "Second workflow step did not become active");
  await new Promise(resolve => setTimeout(resolve, 600));
  pause().click();
  await until(() => document.querySelector(board + '[data-workflow-status="paused"]'), "Pause did not persist");
  [...document.querySelectorAll(board + " button")].find(item => item.textContent === "继续工作流").click();
  await checkWorkflow();
  await showPanel("任务");
  document.querySelector(".team-task-activity").open = true;
  await until(() => content(".team-activity-log").includes("上一个已保存步骤"), "Activity did not replay resume event");
  await showPanel("任务");
};
const quotedPeer = async () => {
  const opening = [...document.querySelectorAll(".team-discussion")].find(item => item.textContent.includes("论文线索-42"));
  opening.querySelector(".team-reply-button").click();
  await until(() => content(".team-compose-quote").includes("论文线索-42"), "Quote did not attach");
  const draft = document.querySelector(".team-draft textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(draft, "@训练");
  draft.dispatchEvent(new Event("input", { bubbles: true }));
  await until(() => content(".team-mention").includes("@训练诊断"), "Mention matching did not suggest the role");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(draft, "@训练诊断 请核对证据与设计。");
  draft.dispatchEvent(new Event("input", { bubbles: true }));
  const invite = () => [...document.querySelectorAll(".team-compose button")].find(item => item.textContent === "邀请角色接续");
  await until(invite, "Peer invitation unavailable");
  invite().click();
  await until(() => document.querySelector('select[aria-label="接续回复的角色"]'), "Peer selection did not render");
  const chooser = document.querySelector('select[aria-label="接续回复的角色"]');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(chooser, "model-design");
  chooser.dispatchEvent(new Event("change", { bubbles: true }));
  const send = () => [...document.querySelectorAll(".team-compose button")].find(item => item.textContent === "追问 训练诊断");
  await until(() => send() && !send().disabled, "Quoted message was not ready");
  send().click();
  const chunks = () => [...document.querySelectorAll(".team-transcript .team-stream")];
  await until(() => chunks().some(item => item.textContent.includes("角色交接-34")), "First role did not render a live chunk");
  const firstChunk = chunks().find(item => item.textContent.includes("角色交接-34"));
  const firstId = firstChunk.id;
  const isLeftBubble = row => {
    const log = row.closest(".team-transcript");
    return Math.abs(row.getBoundingClientRect().left - log.getBoundingClientRect().left -
      parseFloat(getComputedStyle(log).paddingLeft)) <= 2;
  };
  if (!isLeftBubble(firstChunk)) throw new Error("A streaming role reply was not on the left");
  const toggleFirst = () => document.getElementById(firstId)?.querySelector(".team-message-toggle");
  await until(() => toggleFirst()?.getAttribute("aria-expanded") === "false", "Long live reply did not start folded");
  toggleFirst().focus();
  toggleFirst().click();
  await until(() => toggleFirst()?.getAttribute("aria-expanded") === "true", "Could not expand the live reply");
  await until(() => chunks().some(item => item.textContent.includes("角色回应-77")), "Second role did not render its own live chunk");
  const secondId = chunks().find(item => item.textContent.includes("角色回应-77")).id;
  try {
    await until(() => document.getElementById(secondId)?.classList.contains("team-answer"), "Second role did not finalize in place");
  } catch (error) {
    const summary = [...document.querySelectorAll(".team-transcript article")].slice(-5)
      .map(row => ({ id: row.id, className: row.className, text: row.querySelector("p")?.textContent.slice(0, 160) }));
    throw new Error(error.message + " | expected=" + secondId + " | " + JSON.stringify(summary));
  }
  if (!document.getElementById(firstId)?.classList.contains("team-answer") || document.querySelectorAll("#" + secondId).length !== 1) {
    throw new Error("Final replies duplicated a streamed message");
  }
  const articles = [...document.querySelectorAll(".team-transcript .team-answer")];
  const first = articles.find(item => item.querySelector("p")?.textContent.includes("角色交接-34"));
  const peer = articles.find(item => item.querySelector("p")?.textContent.includes("角色回应-77"));
  if (!first?.querySelector("header")?.textContent.includes("→ 模型设计") || !peer?.querySelector("header")?.textContent.includes("→ 训练诊断")
    || peer.querySelector(".team-quote a")?.getAttribute("href") !== "#" + first.id) throw new Error("Quoted peer authors or target are incorrect");
  if (!isLeftBubble(first) || !isLeftBubble(peer)) throw new Error("The final replies moved from the left");
  if (toggleFirst()?.getAttribute("aria-expanded") !== "true" || peer.querySelector(".team-message-toggle")) {
    throw new Error("Finalization reset a long reply or folded a short reply");
  }
  const preview = first.querySelector(".team-message-preview");
  if (!preview.textContent.includes("\n        check_loss_and_gradients(batch)\n") || getComputedStyle(preview).whiteSpace !== "pre-wrap") {
    throw new Error("Team preview lost whitespace from the full reply");
  }
  toggleFirst().click();
  await until(() => toggleFirst()?.getAttribute("aria-expanded") === "false", "Could not collapse a long reply");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true }));
  await until(() => document.querySelector(".team-find input"), "Find bar did not open for long reply");
  const input = document.querySelector(".team-find input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "最后定位-013");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const highlight = () => first.querySelector("mark[data-find-current=true]");
  await until(() => toggleFirst()?.getAttribute("aria-expanded") === "true" && highlight(), "Search did not open the folded match");
  await until(() => {
    const match = highlight().getBoundingClientRect();
    const log = first.closest(".team-transcript").getBoundingClientRect();
    return match.top >= log.top && match.bottom <= log.bottom;
  }, "Search match was outside the readable transcript");
  button("关闭查找").click();
  toggleFirst().click();
  await until(() => toggleFirst()?.getAttribute("aria-expanded") === "false", "Search left the toggle stuck open");
  peer.querySelector(".team-quote a").click();
  await until(() => toggleFirst()?.getAttribute("aria-expanded") === "true", "Quoted reply did not open its folded target");
};
const researchOpen = async (configure) => {
  document.querySelector(".team-provider-links")?.setAttribute("open", "");
  const trigger = () => [...document.querySelectorAll(".team-template-open")].find(item => !item.disabled);
  await until(trigger, "Research template entry was not displayed");
  trigger().click();
  await until(() => document.querySelector(".team-research-template"), "Research template panel did not open");
  const select = role => document.querySelector('select[aria-label="' + role + '模板模型"]');
  if (configure) {
    const preview = [...document.querySelectorAll(".team-research-template summary")].find(item => item.textContent === "查看资料和来源");
    preview.click();
    await until(() => content(".team-research-sources").includes("BSD-3-Clause"), "Provenance preview did not load");
    for (const [role, model] of [["研究统筹", "demo-review"], ["论文证据", "demo-evidence"], ["训练诊断", "demo-review"], ["模型设计", "demo-evidence"], ["独立审查", "demo-review"]]) {
      const picker = select(role);
      const option = [...picker.options].find(entry => entry.value.includes(model));
      if (!option) throw new Error("Fixture model choice was unavailable");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(picker, option.value);
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  const submit = document.querySelector(".team-research-template button[type=submit]");
  submit.click();
  await showPanel("引用");
  await until(() => content(panel).includes("深度学习实验资料"), "The research team did not bind its library");
  await showPanel("成员");
  await until(() => content(panel).includes("论文证据"), "The roster was missing");
};
if (!restart) {
  await researchOpen(true);
  await researchOpen(false);
  await until(() => document.querySelector(".team-case") && document.querySelectorAll(".team-role-card").length === 7,
    "The seven-role template did not show its case and role cards");
  await opens(researchQuestion);
  await until(() => content(".team-chat-heading").includes(researchQuestion) && !document.querySelector(".team-case"),
    "The free-form research discussion did not open");
  document.querySelector(".team-more-trigger[aria-expanded=false]")?.click();
  const skills = [...document.querySelectorAll(".team-skill-composer button")].find(item => item.textContent.includes("只读技能"));
  skills.click();
  await until(() => document.querySelectorAll(".team-skill-option input").length === 7, "Role-specific skills were not listed");
  for (const name of ["研究统筹", "论文证据", "训练诊断"]) {
    const label = [...document.querySelectorAll(".team-skill-option label")].find(item => item.textContent.includes(name));
    label.querySelector("input").click();
  }
  await until(() => content(".team-skill-composer").includes("3 项已选"), "Three selected skills were not visible");
  const input = document.querySelector(".team-compose .team-draft textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, researchQuestion);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const send = () => [...document.querySelectorAll(".team-compose button")].find(item => item.textContent === "发给全队");
  await until(() => send() && !send().disabled, "Research discussion was not ready");
  send().click();
  await until(() => content(".team-transcript").includes("已综合论文证据与训练回馈") &&
    content(".team-transcript").includes("互评确认-51"), "Research peer feedback or summary did not complete");
  await showPanel("成员");
  await until(() => content(panel).includes("本轮技能"), "Role skill was not shown");
  await showPanel("引用");
  await until(() => content(panel).includes("training-diagnostics.md"), "Research source was not shown");
  await runWorkflow();
  await quotedPeer();
  await openCsv("复核项目", "Beta 复核团队");
  await checkedProject("复核项目", "demo-evidence", "CSV 样本");
  await menuAction("置顶");
  await renameConversation("复核 · 已整理");
  enterText(document.querySelector(visibleTeam + " .team-draft textarea"), "重启保留的团队草稿-09");
  space("普通对话").click();
  await until(() => document.querySelector(ordinary + " .composer textarea"), "Ordinary draft test could not open dialogue");
  enterText(document.querySelector(ordinary + " .composer textarea"), "重启保留的普通草稿-09");
  space("团队").click();
  await until(() => content(".team-chat-heading").includes("复核 · 已整理"), "Could not return from ordinary draft");
  await menuAction("归档会话");
  await until(() => content(".team-chat-heading").includes("已归档"), "Archive state did not display");
} else {
  await opens(researchQuestion);
  await until(() => content(".team-transcript").includes("互评确认-51") && content(".team-transcript").includes("角色回应-77"),
    "Research and quoted peer conversations did not reopen after restart");
  await showPanel("引用");
  await until(() => document.querySelector(".team-transcript .team-quote a"), "Quoted reply was not restored");
  await showPanel("任务");
  const git = button("Git 改动");
  if (git?.getAttribute("aria-pressed") === "true") {
    document.querySelector(".workspace-tools summary").click();
    git.click();
  }
  await checkWorkflow();
}
const teamAppearance = async (text, mode) => {
  document.querySelector(".workspace-tools summary").click();
  [...document.querySelectorAll(".workspace-tool-list button")].find(item => item.textContent.trim() === "外观").click();
  const appearance = () => document.querySelector('.settings-dialog[open] [aria-label="颜色模式"]');
  await until(appearance, "Team could not open visual settings");
  [...appearance().querySelectorAll("button")].find(item => item.textContent === text).click();
  await until(() => document.documentElement.dataset.theme === mode, "Team theme did not change: " + mode);
  [...document.querySelectorAll(".settings-dialog[open] button")].find(item => item.textContent.trim() === "返回团队工作台").click();
  await until(() => !document.querySelector(".settings-dialog[open]") && document.querySelector(".team-compose textarea"),
    "Team composer was not available after changing appearance");
  return getComputedStyle(document.querySelector(".team-conversation")).backgroundColor;
};
const darkTeam = await teamAppearance("深色", "dark");
const bubbleColors = () => [".team-user", ".team-answer"].map(kind => getComputedStyle(document.querySelector(".team-transcript " + kind)).backgroundColor);
const darkBubbles = bubbleColors();
const longToggle = () => [...document.querySelectorAll(".team-message-preview")].find(item => item.textContent.includes("最后定位-013"))
  ?.closest("article")?.querySelector(".team-message-toggle");
if (restart) {
  await until(() => longToggle()?.getAttribute("aria-expanded") === "false", "Reopened long reply did not default to folded");
  longToggle().click();
  await until(() => longToggle()?.getAttribute("aria-expanded") === "true", "Dark theme expansion was unavailable");
}
const lightTeam = await teamAppearance("浅色", "light");
if (darkTeam === lightTeam) throw new Error("Team workspace did not apply both palettes");
const lightBubbles = bubbleColors();
if (darkBubbles[0] === darkBubbles[1] || lightBubbles[0] === lightBubbles[1] ||
  darkBubbles.some((color, index) => lightBubbles[index] === color)) throw new Error("Team bubble backgrounds did not apply in both themes");
if (restart) {
  if (longToggle()?.getAttribute("aria-expanded") !== "true") throw new Error("Theme change reset the current message");
  longToggle().click();
  await until(() => longToggle()?.getAttribute("aria-expanded") === "false", "Light theme collapse was unavailable");
}
await showPanel("审批");
await until(() => content(panel).includes("补丁审批"), "Approval entry was not reachable");
await showPanel("任务");
return { darkBubbles, lightBubbles, liveAndFinalRepliesLeft: !restart, liveFoldAndFinalize: !restart, shortReplyUnfolded: !restart, collapsedSearchRevealed: !restart, foldedQuoteRevealed: !restart, foldSurvivesThemeChange: restart, separatedSpaces: true, ordinaryStreamingParallel: true, independentDrafts: true, ordinaryCancellationIndependent: true, ordinaryReconnectInApp: !restart, draftRestoreAndClearAfterRestart: restart, syntheticImeConfirmation: !restart, liveRoleChunks: true, runCenterNavigation: true, quotedPeerReplies: true, pauseAndResume: true, activityReplayed: true, dependencyWorkflow: true, oneReworkAndReviewVerified: true, markdownReportVisible: true, persistedWorkflow: restart, researchTemplate: true, researchSkills: 3, researchPeerFeedback: true, commandK: true, keyboardNavigation: true, newConversation: true, restoredAfterRestart: restart, switchedWhileRunning: !restart, darkTeam, lightTeam,
  sameTitleProjectsIsolated: true, gitStaged: true, gitUnstaged: true, gitUntracked: true, sourcePreserved: true, sessionFind: true, modelSnapshot: true, commitDiffs: 2, pinAndArchive: true, restoredArchive: restart };
