import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

export async function verifyServices({ bridgeOrigin, bridgeToken, apiOrigin, apiToken, canonical, root, signal }) {
  const unauthenticated = await fetch(apiOrigin + "/api/v1/projects");
  assert.equal(unauthenticated.status, 401);
  const scan = await fetch(apiOrigin + "/api/v1/projects/scan", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
    body: JSON.stringify({ project_path: canonical, scan_depth: 0, max_files: 2 }),
  });
  assert.equal(scan.status, 200);
  const evidencePath = join(root, "fixture-workspace.json");
  let saved;
  try { saved = JSON.parse(await readFile(evidencePath, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (saved) {
    const view = JSON.parse(await readFile(join(root, "Bridge", "desktop-view.json"), "utf8"));
    assert.equal(view.kind, "team");
    assert.equal(view.project, join(dirname(canonical), "复核项目"));
    const db = new DatabaseSync(join(root, "Bridge", "teams", "workbench.sqlite"), { readOnly: true });
    try {
      const metadata = db.prepare(
        "SELECT chats.title, chat_labels.pinned, chat_labels.archived FROM chats JOIN chat_labels ON chat_labels.chat=chats.id WHERE chats.id=? AND chats.team=?"
      ).get(view.chatId, view.teamId);
      assert.equal(metadata?.title, "复核 · 已整理");
      assert.equal(metadata.pinned, 1);
      assert.equal(metadata.archived, 1);
    } finally { db.close(); }
    const phases = JSON.parse(await readFile(join(root, "fixture-research-phases.json"), "utf8"));
    assert.equal(phases.length, 8);
    const workflowPhases = JSON.parse(await readFile(join(root, "fixture-workflow-phases.json"), "utf8"));
    assert.equal(workflowPhases.length, 9);
    assert.equal(workflowPhases.filter(entry => entry.phase === "TEAM_WORKFLOW_PLAN").length, 1);
    assert.equal(workflowPhases.filter(entry => entry.role === "训练诊断" && entry.phase === "TEAM_WORKFLOW_TASK" && !entry.rework).length, 1);
    const libraryDb = new DatabaseSync(join(root, "Bridge", "knowledge", "index.sqlite"), { readOnly: true });
    try {
      const library = libraryDb.prepare("SELECT library FROM bundled_libraries WHERE project=? AND pack=?")
        .get(view.project, "deep-learning-lab-v1");
      assert.equal(libraryDb.prepare("SELECT count(*) AS count FROM documents WHERE library=?").get(library.library).count, 4);
    } finally { libraryDb.close(); }
    const teamDb = new DatabaseSync(join(root, "Bridge", "teams", "workbench.sqlite"), { readOnly: true });
    try {
      const rows = teamDb.prepare("SELECT team, chat FROM installed_team_templates WHERE project=? AND template=?")
        .all(view.project, "deep-learning-lab-v2");
      assert.equal(rows.length, 1);
      const structured = teamDb.prepare("SELECT team FROM installed_team_templates WHERE project=? AND template=?")
        .all(view.project, "deep-learning-roles-v1");
      assert.equal(structured.length, 1);
      assert.equal(teamDb.prepare("SELECT count(*) AS count FROM chats WHERE team=?").get(structured[0].team).count, 1);
      assert.equal(teamDb.prepare("SELECT count(*) AS count FROM chats WHERE team=?").get(rows[0].team).count, 1);
      const { data } = teamDb.prepare("SELECT data FROM team_workflows WHERE chat=?").get(rows[0].chat);
      const workflow = JSON.parse(data);
      assert.equal(workflow.status, "completed");
      assert.match(workflow.report, /training-diagnostics\.md · 第 \d+–\d+ 行/);
      assert.deepEqual(workflow.tasks[1].attempts.map(attempt => attempt.handoffs), [[{ id: "diagnose", attempt: 1 }], [{ id: "diagnose", attempt: 1 }], [{ id: "diagnose", attempt: 2 }]]);
    } finally { teamDb.close(); }
    const modelPort = Number(await readFile(join(root, "fixture-reading-port"), "utf8"));
    const provider = createServer(async (req, res) => {
      try {
        const parts = [];
        for await (const part of req) parts.push(part);
        const body = JSON.parse(Buffer.concat(parts).toString());
        assert.equal(req.url, "/v1/chat/completions");
        assert.equal(body.model, "demo-review");
        assert.equal(body.tools?.length ?? 0, 0);
        const user = body.messages.findLast(message => message.role === "user")?.content;
        const text = typeof user === "string" ? user : user?.map(part => part.text ?? "").join("");
        const { question } = JSON.parse(text);
        const match = /^NaN 训练损失 阅读(记录-\d+|锚点-(宽窗|窄窗))$/.exec(question);
        assert.ok(match, "Unexpected reading fixture prompt");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const frame = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
          id: "desktop-reading", object: "chat.completion.chunk", created: 1, model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
        }) + "\n\n");
        if (match[2]) {
          // WebKit may throttle timers while the window is in the background.
          // Advance only once the UI has actually checked the previous phase.
          const width = match[2] === "宽窗" ? "wide" : "narrow";
          const pathFor = step => join(root, "reading-" + width + "-" + step);
          const waitFor = async step => {
            const path = pathFor(step);
            const deadline = Date.now() + 30_000;
            while (Date.now() < deadline && !res.destroyed) {
              try { await readFile(path); return; }
              catch (error) { if (error.code !== "ENOENT") throw error; }
              await delay(50, undefined, { signal });
            }
            throw new Error("No reading acknowledgement for " + width + "-" + step);
          };
          await Promise.all(["ready", "chunk"].map(step => rm(pathFor(step), { force: true })));
          frame({ role: "assistant", content: "阅读首段-" + match[2] });
          await waitFor("ready");
          frame({ content: "\n分块追加-" + match[2] + "\n" + "在读旧消息时继续输出。\n".repeat(6) });
          await waitFor("chunk");
          frame({ content: "阅读定稿-" + match[2] });
        } else frame({ role: "assistant", content: "短消息：阅读" + match[1] });
        frame({}, "stop");
        res.end("data: [DONE]\n\n");
      } catch (error) {
        console.error("Reading fixture assertion:", error.message);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    provider.listen(modelPort, "127.0.0.1");
    await once(provider, "listening", { signal });
    signal.addEventListener("abort", () => { provider.closeAllConnections(); provider.close(); }, { once: true });
    return { ...saved, restarted: true, archiveMetadataPersisted: true, researchTemplateDeduplicated: true,
      distinctRoleGuidesVerified: true, researchPhases: phases, workflowPhases };
  }
  const calls = [];
  const researchPhases = [];
  const workflowPhases = [];
  let designAttempts = 0;
  const researchAnswer = async (context, prompt, model) => {
    const phase = prompt.match(/Phase: (TEAM_[A-Z_]+)/)?.[1];
    const role = prompt.match(/Role: ([^\\]+?)\\n/)?.[1];
    const expected = { 研究统筹: ["research-coordination"], 论文证据: ["paper-evidence"],
      训练诊断: ["training-diagnostics"], 数据审查: [], 评估复现: [], 模型设计: [], 独立审查: [] };
    assert.ok(Object.hasOwn(expected, role));
    assert.deepEqual(context.skillGuides?.map(skill => skill.id) ?? [], expected[role]);
    assert.equal(context.file, undefined);
    assert.equal(context.files, undefined);
    assert.ok(context.sources.some(source => source.name === "training-diagnostics.md" && source.from > 0 && source.to >= source.from));
    if (role === "论文证据") assert.equal(model, "demo-evidence");
    if (role === "训练诊断") {
      assert.equal(model, "demo-review");
      assert.match(context.discussion[0].text, /论文线索-42/);
    }
    if (phase === "TEAM_DISCUSSION_RESPONSE") assert.ok(context.discussion.some(item => item.text.includes("训练回馈-17")));
    if (phase === "TEAM_DISCUSSION_SUMMARY") assert.ok(context.discussion.some(item => item.text.includes("互评确认-51")));
    researchPhases.push({ phase, role, model, guides: expected[role] });
    if (phase === "TEAM_DISCUSSION_SUMMARY") {
      await writeFile(join(root, "fixture-research-phases.json"), JSON.stringify(researchPhases, null, 2));
      return "已综合论文证据与训练回馈。训练损失异常应按步骤核对。[1]";
    }
    if (phase === "TEAM_DISCUSSION_RESPONSE") return "互评确认-51：已回应训练回馈。[1]";
    if (role === "论文证据") return "论文线索-42：记录首次异常步骤。[1]";
    if (role === "训练诊断") return "训练回馈-17：沿论文线索核对输入和梯度。[1]";
    return "按当前职责核对已给出的范围。[1]";
  };
  const workflowAnswer = async (context, prompt, model) => {
    const phase = prompt.match(/Phase: (TEAM_WORKFLOW_[A-Z]+)/)?.[1];
    const role = prompt.match(/Role: ([^\\]+?)\\n/)?.[1];
    const settings = {
      研究统筹: ["demo-review", "research-coordination"], 训练诊断: ["demo-review", "training-diagnostics"],
      模型设计: ["demo-evidence", "model-design"], 独立审查: ["demo-review", "independent-review"],
    };
    assert.ok(Object.hasOwn(settings, role));
    const [modelId, guide] = settings[role];
    assert.equal(model, modelId);
    assert.deepEqual(context.skillGuides.map(item => item.id), [guide]);
    assert.ok(context.sources.some(source => source.name === "training-diagnostics.md" && source.from <= source.to));
    for (const key of ["files", "file", "webSources", "history"]) assert.equal(context[key], undefined);
    workflowPhases.push({ phase, role, model, rework: Boolean(context.rework), round: context.round, guides: [guide] });
    if (phase === "TEAM_WORKFLOW_PLAN") {
      assert.deepEqual(context.eligible.map(item => item.id).sort(), ["diagnostics", "model-design"]);
      return JSON.stringify({ tasks: [
        { id: "design", roleId: "model-design", title: "比较模型基线", brief: "根据诊断设计最小对照", dependsOn: ["diagnose"] },
        { id: "diagnose", roleId: "diagnostics", title: "诊断校正", brief: "列出日志观察与证据缺口", dependsOn: [] },
      ] });
    }
    if (phase === "TEAM_WORKFLOW_TASK") {
      if (role === "训练诊断") {
        assert.deepEqual(context.handoffs, []);
        if (!context.rework) return "交接-初稿-18：首个异常步骤需要校验。[1]";
        assert.match(context.rework.previous, /交接-初稿-18/);
        assert.match(context.rework.notes[0], /区分观测与假设/);
        return "交接-修订-29：区分已提供的异常和假设。[1]";
      }
      assert.match(context.handoffs[0].result, context.rework ? /交接-修订-29/ : /交接-初稿-18/);
      if (++designAttempts === 1) await delay(2900);
      return context.rework ? "基线-复核-62：沿新版诊断分离数据和梯度验证。[1]" : "先按初稿配置两个对照。[1]";
    }
    if (phase === "TEAM_WORKFLOW_REVIEW") {
      assert.equal(context.findings.length, 2);
      if (context.round === 1) return JSON.stringify({ decision: "return", taskId: "diagnose", notes: ["区分观测与假设。"] });
      assert.match(context.findings[1].result, /基线-复核-62/);
      return JSON.stringify({ decision: "accept", taskId: null, notes: ["修订证据与依赖交接已核对。"] });
    }
    assert.equal(phase, "TEAM_WORKFLOW_REPORT");
    assert.equal(context.reviews.length, 2);
    assert.equal(context.findings[1].status, "done");
    await writeFile(join(root, "fixture-workflow-phases.json"), JSON.stringify(workflowPhases, null, 2));
    return JSON.stringify({ summary: "建议分离数据和梯度验证。[1] [99]", openIssues: ["尚无真实训练记录。"] });
  };
  const folder = await realpath(dirname(canonical));
  const second = join(folder, "复核项目");
  await mkdir(second);
  for (const [project, marker] of [[canonical, "alpha"], [second, "beta"]]) {
    const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: project,
      env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, stdio: "pipe" });
    git("init", "-b", marker + "-fixture");
    await writeFile(join(project, marker + ".txt"), marker + "-initial\n");
    git("add", "--", marker + ".txt");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Synthetic baseline");
    await writeFile(join(project, marker + ".txt"), marker + "-before\n");
    git("add", "--", marker + ".txt");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Synthetic second change");
    await writeFile(join(project, marker + ".txt"), marker + "-staged\n");
    git("add", "--", marker + ".txt");
    await writeFile(join(project, marker + ".txt"), marker + "-working\n");
    await writeFile(join(project, marker + "-new.txt"), marker + "-new\n");
  }
  const provider = createServer(async (req, res) => {
    try {
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts).toString());
      assert.equal(req.url, "/v1/chat/completions");
      const prompt = JSON.stringify(body.messages);
      const user = body.messages.findLast(message => message.role === "user")?.content;
      const text = typeof user === "string" ? user : user?.map(part => part.text ?? "").join("");
      if (["NORMAL-SPLIT-081", "NORMAL-SPLIT-SEED-08"].includes(text)) {
        assert.equal(body.model, "demo-evidence");
        assert.doesNotMatch(prompt, /后台任务标记|团队草稿专用-08|NaN 训练损失/);
        const seed = text.includes("SEED");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const send = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({ id: "native-normal-v08",
          object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
        send({ role: "assistant", content: seed ? "先检查原始 CSV 的表头，再比较相邻列和非相邻列的名称。" : "普通对话首段-81" });
        if (!seed) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 16000);
            res.once("close", () => { clearTimeout(timer); resolve(); });
          });
          if (res.destroyed) return;
          send({ content: " · 普通对话尾段-82" });
        }
        send({}, "stop");
        res.end("data: [DONE]\n\n");
        return;
      }
      assert.equal(body.tools?.length ?? 0, 0);
      const context = JSON.parse(text);
      let content;
      if (prompt.includes("Phase: TEAM_PEER_REPLY")) {
        assert.equal(body.model, "demo-evidence");
        assert.match(context.incoming.text, /角色交接-34/);
        assert.match(context.quotedMessage.text, /论文线索-42/);
        content = "角色回应-77：我收到训练诊断的交接。";
      } else if (prompt.includes("Phase: TEAM_FOLLOW_UP") && context.quotedMessage) {
        assert.equal(body.model, "demo-review");
        assert.equal(context.handoffTo, "模型设计");
        assert.match(context.quotedMessage.text, /论文线索-42/);
        content = [
          "角色交接-34：请模型设计检查诊断是否能做对照。",
          "固定数据切分和初始权重，记录每组的随机种子。",
          "比较首个异常批次的输入范围、标签分布与梯度范数。",
          "每次只改变一个参数，保留相同批大小的基线。",
          "保留时间戳、批次编号和可复现的版本号。",
          "    for batch in batches:",
          "        check_loss_and_gradients(batch)",
          "形状记录：" + "批次样本运行基线".repeat(25),
          "长标识：" + "training_fixture_identifier_".repeat(10),
          "最后定位-013：确认引用跳转和复制时保留这段正文。",
        ].join("\n");
      } else if (prompt.includes("Phase: TEAM_WORKFLOW_")) {
        content = await workflowAnswer(context, prompt, body.model);
      } else if (context.question.includes("NaN 训练损失")) {
        content = await researchAnswer(context, prompt, body.model);
      } else {
        assert.match(prompt, /重复列名|运行中心/);
        calls.push(body.model);

        content = body.model === "demo-review"
          ? "核对建议：先检测重复列名，再读取数据。[1]" : "可先创建包含重复列名的 CSV 样本，检查失败报告是否明确。[1]";
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const slow = prompt.includes("后台任务标记") || context.question.includes("运行中心 · Beta");
      const quoted = prompt.includes("Phase: TEAM_PEER_REPLY") || (prompt.includes("Phase: TEAM_FOLLOW_UP") && context.quotedMessage);
      if (slow || quoted) {
        const split = content.includes("最后定位-013") ? content.indexOf("最后定位-013") : quoted ? content.indexOf("：") + 1 : 5;
        res.write("data: " + JSON.stringify({ id: "desktop-fixture", object: "chat.completion.chunk", created: 1, model: body.model,
          choices: [{ index: 0, delta: { role: "assistant", content: content.slice(0, split) }, finish_reason: null }] }) + "\n\n");
        await delay(slow ? 21000 : split > 100 ? 3200 : 1800);
        content = content.slice(split);
      }
      for (const [delta, finish_reason] of [[{ ...(slow || quoted ? {} : { role: "assistant" }), content }, null], [{}, "stop"]]) {
        res.write("data: " + JSON.stringify({ id: "desktop-fixture", object: "chat.completion.chunk", created: 1, model: body.model,
          choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
      }
      res.end("data: [DONE]\n\n");
    } catch (error) { console.error("Local fixture assertion:", error.message); res.writeHead(500).end(); }
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening", { signal });
  await writeFile(join(root, "fixture-reading-port"), String(provider.address().port));
  signal.addEventListener("abort", () => { provider.closeAllConnections(); provider.close(); }, { once: true });

  const url = bridgeOrigin.replace("http", "ws") + "/ws";
  const external = new WebSocket(url, { origin: "https://invalid.example" });
  const [originError] = await once(external, "error", { signal });
  assert.match(originError.message, /401/);

  const ws = new WebSocket(url, { origin: bridgeOrigin });
  const messages = [];
  ws.on("message", data => messages.push(JSON.parse(data)));
  let idSequence = 0;
  const wait = async predicate => {
    for (let i = 0; i < 180; i++) {
      signal.throwIfAborted();
      const result = messages.find(predicate);
      if (result) return result.payload;
      await delay(50, undefined, { signal });
    }
    throw new Error("Desktop WebSocket did not reply");
  };
  const request = async (type, args = {}, success = true) => {
    const id = "desktop-test-" + ++idSequence;
    ws.send(JSON.stringify({ id, type, ...args }));
    const response = await wait(message => message.kind === "response" && message.payload.id === id);
    assert.equal(response.success, success, response.error);
    return response.data;
  };
  const oneMessageForTurn = (history, turn, kind) => {
    const matches = history.messages.filter(message => message.turn === turn && message.kind === kind);
    assert.equal(matches.length, 1, `Expected one ${kind} for turn ${turn}`);
    return matches[0];
  };
  try {
    await once(ws, "open", { signal });
    const unauthenticated = new WebSocket(url, { origin: bridgeOrigin });
    await once(unauthenticated, "open", { signal });
    const denied = once(unauthenticated, "close", { signal });
    unauthenticated.send(JSON.stringify({ type: "team_list", scope: canonical }));
    assert.equal((await denied)[0], 1008);
    await request("auth", { token: bridgeToken });
    const ready = await wait(message => message.kind === "ready");
    const scope = ready.project;
    assert.equal(scope, canonical);
    assert.equal(ready.desktopView.kind, "project");
    const baseUrl = "http://127.0.0.1:" + provider.address().port + "/v1";
    const providerId = "desktop-demo";
    await request("save_model_provider", { provider: {
      id: providerId, name: "桌面本地模拟", api: "openai-completions", apiKey: randomBytes(16).toString("hex"),
      authHeader: true, baseUrl,
      models: [{ id: "demo-review", name: "审查模拟", contextWindow: 16384, maxTokens: 1024 },
        { id: "demo-evidence", name: "证据模拟", contextWindow: 16384, maxTokens: 1024 }],
    } });
    await wait(message => message.kind === "ready" && message !== messages[0] &&
      messages.filter(item => item.kind === "ready").length >= 2);
    const library = await request("knowledge_create", { name: "CSV 校验示例" });
    await request("knowledge_import", { libraryId: library.id, name: "csv-checklist.txt",
      content: "重复列名需要在读取数据之前检查。测试应覆盖相邻重复和非相邻重复。\n" });
    const { models } = await request("get_available_models");
    const review = models.find(model => model.provider === providerId && model.id === "demo-review");
    const evidence = models.find(model => model.provider === providerId && model.id === "demo-evidence");
    assert.ok(review && evidence);
    const draft = (name, first, other) => ({
      name, libraryId: null, main: { name: "协调", model: first },
      roles: [{ id: "review", name: "审查", profile: "reviewer", model: first },
        { id: "evidence", name: "证据", profile: "scout", model: other }],
    });
    await request("add_project", { path: second });
    await request("desktop_open", { view: { kind: "project", project: second } });
    await wait(message => message.kind === "ready" && message.payload.project === second);
    await request("set_model", { provider: providerId, modelId: evidence.id });
    await request("prompt", { message: "NORMAL-SPLIT-SEED-08" });
    await wait(message => message.kind === "event" && message.payload.type === "agent_settled");
    const seeded = await request("get_state");
    await request("desktop_visit", { view: { kind: "session", project: second, session: seeded.sessionFile.split("/").at(-1) } });
    // Current templates produce structured role cards. Seed the supported discussion
    // template separately so we can also exercise free-form peer replies and streaming.
    const { researchPack } = await request("team_list", { scope: second });
    const discussionTeam = await request("team_install_template", {
      scope: second, templateId: "deep-learning-lab-v2",
      models: researchPack.roles.map(({ id }) => ({ role: id, model: ["papers", "model-design"].includes(id) ? evidence : review })),
    });
    await request("team_chat_label", { scope: second, teamId: discussionTeam.team.id, chatId: discussionTeam.chat.id,
      operation: "rename", value: "NaN 训练损失如何核对？" });
    const beta = await request("team_save", { scope: second, teamId: null, config: draft("Beta 复核团队", evidence, review) });
    const betaChat = await request("team_new_chat", { scope: second, teamId: beta.id, role: "main" });
    const betaScope = { scope: second, teamId: beta.id, chatId: betaChat.id };
    const betaPrompt = await request("team_prompt", { ...betaScope, text: "如何测试 CSV 的重复列名？" });
    let betaAnswer;
    for (let i = 0; i < 100; i++) {
      const history = await request("team_history", betaScope);
      if (!history.active) {
        betaAnswer = oneMessageForTurn(history, betaPrompt.turn, "answer");
        break;
      }
      await delay(100, undefined, { signal });
    }
    assert.ok(betaAnswer, "The desktop Beta prompt did not finish.");
    assert.match(betaAnswer.model, /demo-evidence$/);
    const beforeAlpha = new Set(messages);
    await request("desktop_open", { view: { kind: "project", project: scope } });
    await wait(message => !beforeAlpha.has(message) && message.kind === "ready" && message.payload.project === scope);
    calls.length = 0;
    const team = await request("team_save", { scope, teamId: null, config: {
      name: "Alpha 数据团队", libraryId: library.id, main: { name: "协调", model: review },
      roles: [{ id: "review", name: "代码审查", profile: "reviewer", model: review },
        { id: "evidence", name: "证据调查", profile: "scout", model: evidence }],
    } });
    const chat = await request("team_new_chat", { scope, teamId: team.id, role: "main" });
    const key = { scope, teamId: team.id, chatId: chat.id };
    const discussion = await request("team_discuss", { ...key, text: "如何测试 CSV 的重复列名？" });
    for (let i = 0; i < 100; i++) {
      const history = await request("team_history", key);
      if (!history.active) {
        const answer = oneMessageForTurn(history, discussion.turn, "answer");
        const { report } = oneMessageForTurn(history, discussion.turn, "report");
        assert.equal(report.kind, "discussion");
        assert.equal(report.status, "completed");
        assert.ok(report.refs.some(ref => ref.id === answer.id));
        assert.match(answer.text, /\[1\]/);
        assert.equal(answer.sources[0].name, "csv-checklist.txt");
        assert.deepEqual(calls, ["demo-review", "demo-evidence", "demo-review", "demo-review"]);
        const index = await request("desktop_index");
        assert.equal(index.length, 2);
        assert.equal(index.flatMap(group => group.entries).filter(entry => entry.title === "如何测试 CSV 的重复列名？").length, 2);
        await request("desktop_git_status", { project: second }, false);
        await request("desktop_open", { view: { kind: "team", project: scope, teamId: team.id, chatId: betaChat.id } }, false);
        await request("desktop_visit", { view: { kind: "team", project: scope, teamId: team.id, chatId: chat.id } });
        const result = { authenticated: true, unauthenticatedDenied: true, externalOriginDenied: true, modelCalls: calls.length,
          teamReplies: history.messages.filter(item => item.turn === discussion.turn && ["discussion", "answer"].includes(item.kind)).length,
          source: answer.sources[0].name, crossProjectAccessDenied: true };
        await request("team_prompt", { ...key, text: "重复列名后台任务标记" });
        await request("team_chat_label", { ...key, operation: "archive", value: true }, false);
        await request("team_new_chat", { scope, teamId: team.id, role: "main", models:
          ["main", "review", "evidence"].map(role => ({ role, model: { provider: "missing-fixture", id: "unavailable" } })) }, false);
        result.archiveRunningDenied = true;
        result.invalidModelsDenied = true;
        assert.equal((await request("team_history", key)).active, true);
        const before = new Set(messages);
        await request("desktop_space", { space: "team", project: second });
        await wait(message => !before.has(message) && message.kind === "ready" && message.payload.project === second);
        const centerChat = await request("team_new_chat", { scope: second, teamId: beta.id, role: "main" });
        const centerRun = await request("team_prompt", { scope: second, teamId: beta.id, chatId: centerChat.id, text: "运行中心 · Beta 慢回复" });
        const runtime = await request("desktop_run_index", { filter: "running" });
        assert.ok(runtime.some(item => item.view.project === scope && item.view.chatId === chat.id));
        assert.ok(runtime.some(item => item.turn === centerRun.turn && item.view.project === second));
        const beforeReturn = new Set(messages);
        await request("desktop_open", { view: { kind: "team", project: scope, teamId: team.id, chatId: chat.id } });
        await wait(message => !beforeReturn.has(message) && message.kind === "ready" && message.payload.project === scope);
        result.concurrentRunCenterProjects = 2;
        await request("desktop_space", { space: "dialogue" });
        result.freshDefaultDialogue = true;
        await writeFile(evidencePath, JSON.stringify(result));
        return result;
      }
      await delay(100, undefined, { signal });
    }
    assert.fail("The desktop team did not finish.");
  } finally {
    ws.close();
  }
}
