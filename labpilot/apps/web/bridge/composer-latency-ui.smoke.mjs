import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const captures = process.env.LABPILOT_POLISH_CAPTURES;
const baseline = process.env.LABPILOT_BASELINE_DIST;
if (captures) await mkdir(captures, { recursive: true });

const prompt = "合成示例：复核验证集的准确率";
const answer = "验证集有 200 条，180 条正确，准确率为 90%。中文子集有 60 条，但缺少答对数，应在汇报中单列为待核对。";
const followUp = "下一步，列出中文子集需要补记的字段。";
let release;
const waitForRelease = new Promise(resolve => { release = resolve; });
let requests = 0;
try {
  await runTeamBrowser({
    fixtureName: "composer-latency", appearance: "system", appDist: baseline, captures, allowOrdinaryTools: true,
    async onModel(body) {
      requests++;
      assert.match(JSON.stringify(body.messages), new RegExp(prompt));
      assert.doesNotMatch(JSON.stringify(body.messages), new RegExp(followUp));
      await waitForRelease;
      return answer;
    },
    async exercise({ cdp, evaluate, has, click, input, capture, until }) {
      try {
        const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
        const setTheme = theme => cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
        const readyTheme = theme => until(() => evaluate("document.documentElement?.dataset.theme === " + JSON.stringify(theme)), "Theme did not apply");
        const composer = ".composer textarea";
        const readDraft = () => evaluate('document.querySelector(".composer textarea").value');
        const toolbar = () => evaluate(`(() => {
          const field = document.querySelector(".composer textarea");
          const tools = document.querySelector(".composer-bottom");
          const frame = tools.closest(".composer").getBoundingClientRect();
          const bounds = tools.getBoundingClientRect();
          const button = tools.querySelector(".send-button").getBoundingClientRect();
          return { toolbarHeight: Math.round(bounds.height), inFrame: bounds.top >= frame.top && bounds.bottom <= frame.bottom + 1,
            sendVisible: button.height >= 30 && button.bottom <= innerHeight, canEdit: !field.disabled && !field.readOnly };
        })()`);
        await size(1280, 800);
        await setTheme("dark");
        await readyTheme("dark");
        await until(() => has(".desktop-spaces button:first-child:not(:disabled)"), "Bridge is not ready");
        await click(".desktop-spaces button:first-child");
        await until(() => has(".desktop-dialogue-surface:not([hidden]) .material-research-entry button:not(:disabled)"), "Ordinary view not ready");
        await click(".new-chat");
        await until(() => has(".material-research-entry button:not(:disabled)"), "New chat is still loading");
        if (!baseline) {
          const top = () => evaluate("document.querySelector('.composer textarea').getBoundingClientRect().top");
          for (const width of [851, 1100, 1152]) {
            await size(width, 568);
            if (width >= 1100) {
              await click(".desktop-run-trigger");
              await until(() => has(".desktop-runs[open]"), "No docked run center");
            }
            const before = await top();
            await input(composer, "可清除的草稿");
            await until(() => has(".composer .clear-draft"), "No clear action");
            assert.ok(Math.abs((await top()) - before) <= 2, "Input moved at " + width);
            const controlsFit = await evaluate(`(() => {
              const toolbar = document.querySelector(".composer-bottom");
              const attachment = toolbar.querySelector("input[type=file]");
              const hit = element => {
                const box = element.getBoundingClientRect();
                return box.width > 0 && [box.left + 3, box.x + box.width / 2, box.right - 3].every(x =>
                  element.contains(document.elementFromPoint(x, box.y + box.height / 2)));
              };
              return toolbar.scrollWidth <= toolbar.clientWidth + 1 && hit(attachment) &&
                [...toolbar.querySelectorAll(".option, .clear-draft, .send-button")].every(hit);
            })()`);
            assert.ok(controlsFit, "A toolbar action is obstructed at " + width);
            if (width === 1100) await capture("00-docked-draft");
            await click(".composer .clear-draft");
            await until(async () => await readDraft() === "", "Clear action did not remove draft");
            assert.ok(Math.abs((await top()) - before) <= 2, "Clearing shifted input at " + width);
            if (width >= 1100) await click(".run-panel-close");
          }
          await size(1280, 800);
          assert.equal(requests, 0);
        }
        await evaluate('document.querySelector(".composer textarea").focus()');
        const outline = await evaluate('getComputedStyle(document.querySelector(".composer")).outlineStyle');
        if (!baseline) assert.equal(outline, "none");
        await capture("01-launch-focused-wide-dark");
        await input(composer, prompt);
        await until(() => has(".composer .send-button:not(:disabled)"), "Send action not ready");
        await click(".composer .send-button");
        await until(() => requests === 1, "Model did not receive the initial message");
        assert.equal(await has(".dialogue-handoff-entry"), false);
        await evaluate('const field = document.querySelector(".composer textarea"); field.focus(); field.select();');
        await cdp("Input.insertText", { text: followUp });
        assert.equal(await readDraft(), followUp);
        const wide = await toolbar();
        for (const [type, key] of [["rawKeyDown", "Enter"], ["keyUp", "Enter"]]) {
          await cdp("Input.dispatchKeyEvent", { type, key, code: "Enter", windowsVirtualKeyCode: 13 });
        }
        assert.equal(requests, 1);
        await capture("02-pending-wide-dark");

        await size(760, 568);
        if (await has('.sidebar-brand button[aria-expanded="true"]')) await click(".sidebar-brand button");
        await until(() => has(".app-sidebar.collapsed"), "Compact rail did not close");
        const narrow = await toolbar();
        await capture("03-pending-narrow-dark");
        assert.equal(await readDraft(), followUp);
        release();
        await until(() => has(".dialogue-handoff-entry"), "The held answer did not finish");
        assert.equal(await readDraft(), followUp);
        assert.equal(requests, 1);
        await setTheme("light");
        await readyTheme("light");
        const settled = await toolbar();
        await capture("04-replied-narrow-light");
        if (!baseline) {
          await size(1100, 568);
          if (await has(".app-sidebar.collapsed")) await click(".sidebar-brand button");
          await click(".desktop-run-trigger");
          await until(() => has(".desktop-runs[open]"), "Cannot dock the run center with a saved reply");
          await click(".composer .clear-draft");
          await until(async () => await readDraft() === "", "Cannot clear the follow-up");
          const top = () => evaluate("document.querySelector('.composer textarea').getBoundingClientRect().top");
          for (const width of [1100, 1120, 1152, 1261, 1262]) {
            await size(width, 568);
            const initial = await top();
            const { toolbarHeight } = await toolbar();
            await input(composer, "字");
            await until(() => has(".composer .clear-draft"), "Clear action not rendered");
            const filled = await toolbar();
            assert.equal(filled.toolbarHeight, toolbarHeight, "Toolbar wrapped when typing at " + width);
            assert.ok(Math.abs(await top() - initial) <= 2 && filled.sendVisible && filled.inFrame, "Field moved at " + width);
            await click(".composer .clear-draft");
            await until(async () => await readDraft() === "", "Cannot clear short text");
          }
          await input(composer, followUp);
          await click(".run-panel-close");
          await size(760, 568);
        }
        for (const state of [wide, narrow, settled]) {
          assert.ok(state.inFrame && state.canEdit && state.sendVisible && state.toolbarHeight >= 39, JSON.stringify(state));
        }
        const nav = await evaluate('performance.timeOrigin');
        await cdp("Page.reload");
        await until(() => evaluate("performance.timeOrigin !== " + nav + ' && document.querySelector(".composer textarea")?.value === ' + JSON.stringify(followUp)),
          "Second draft did not survive reload");
        assert.equal(requests, 1);
        console.log(JSON.stringify({ outline, wide, narrow, settled, modelRequests: requests, secondDraftAfterReload: true }));
      } finally { release(); }
    },
  });
} finally { release(); }
