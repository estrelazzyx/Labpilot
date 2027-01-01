import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ordinarySessionDir } from "./desktop-navigation.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const field = ".composer textarea";
const text = Array.from({ length: 54 }, (_, i) => "样本 " + i + " 的初步结果与分析").join("\n");
const primary = "review.jsonl";
const first = "重复测量";
const second = "同一项目的另一份记录";
const third = "另一项目的同名会话文件";

await runTeamBrowser({
  fixtureName: "draft-position", secondProject: true, captures: process.env.LABPILOT_DRAFT_POSITION_CAPTURES,
  onModel() { assert.fail("Reading a draft must not submit a prompt"); },
  async prepareStorage({ storage, project }) {
    const other = join(dirname(project), "other-project");
    for (const [cwd, file, title] of [[project, primary, first], [project, "other.jsonl", second], [other, primary, third]]) {
      const dir = ordinarySessionDir(storage, cwd);
      await mkdir(dir, { recursive: true });
      const timestamp = new Date().toISOString();
      const rows = [
        { type: "session", version: 3, id: file, timestamp, cwd },
        { type: "message", id: "a", parentId: null, timestamp,
          message: { role: "user", content: [{ type: "text", text: title }], timestamp: Date.now() } },
      ];
      await writeFile(join(dir, file), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    }
    await writeFile(join(storage, "desktop-spaces.json"), JSON.stringify([project, other].map(project =>
      ({ kind: "session", project, session: primary }))));
  },
  async exercise({ click, has, evaluate, until, input, capture }) {
    const loaded = async (title, value) => {
      await until(async () => await has(".new-chat:enabled") &&
        await evaluate('document.querySelector(".user-bubble")?.textContent') === title &&
        await evaluate('document.querySelector(".composer textarea")?.value') === value, "Wrong draft for " + title);
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    };
    const switchProject = async (title, value) => {
      await click(".workspace-name");
      const target = ".project-results button:not(.is-current):enabled";
      await until(() => has(target), "Missing second project");
      await click(target);
      await loaded(title, value);
    };
    const position = () => evaluate(`(() => {
      const f = document.querySelector(".composer textarea");
      return [f.selectionStart, f.selectionEnd, f.selectionDirection, f.scrollTop];
    })()`);
    const select = async (line, count) => {
      await evaluate(`(() => {
        const f = document.querySelector(".composer textarea");
        const offset = f.value.indexOf("样本 " + ${line} + " ");
        f.focus();
        f.setSelectionRange(offset, offset + ${count}, ${count} ? "backward" : "none");
        f.scrollTop = parseFloat(getComputedStyle(f).lineHeight) * (${line} - 2);
      })()`);
      const result = await position();
      assert.ok(result[0] > 0 && result[3] > 0);
      return result;
    };
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop not ready");
    await click(".desktop-spaces button:first-child");
    await loaded(first, "");
    await input(field, text);
    const range = await select(16, 8);
    assert.equal(range[2], "backward");
    await capture("01-before");
    await click('.desktop-thread[title="' + second + '"]');
    await loaded(second, "");
    await input(field, "短稿");
    await click('.desktop-thread[title="' + first + '"]');
    await loaded(first, text);
    assert.deepEqual(await position(), range, "History navigation lost the selection or reading position");
    await capture("02-restored");
    const caret = await select(31, 0);
    await switchProject(third, "");
    // Identical text and session names must not link two projects' selections.
    await input(field, text);
    const other = await select(9, 4);
    await switchProject(first, text);
    assert.deepEqual(await position(), caret, "Caret moved after switching projects");
    await switchProject(third, text);
    assert.deepEqual(await position(), other, "Other project's selection was overwritten");
    console.log(JSON.stringify({ backwardSelection: true, position: true, perProject: true }));
  },
});
