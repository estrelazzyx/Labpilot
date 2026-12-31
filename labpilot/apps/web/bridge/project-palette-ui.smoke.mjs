import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ordinarySessionDir } from "./desktop-navigation.mjs";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

const projects = [];
const folders = ["North Study", "South Study"].map(region => "2026 年度联合研究与实验记录归档目录 - " + region);
const name = "计算实验室";
const field = ".desktop-dialogue-surface:not([hidden]) .composer textarea";
const results = "#desktop-palette-results [role=option]";
await runTeamBrowser({
  fixtureName: "project-palette", captures: process.env.LABPILOT_PROJECT_PALETTE_CAPTURES,
  onModel() { assert.fail("Project navigation must not submit a prompt"); },
  async prepareStorage({ storage, project }) {
    for (const folder of folders) {
      const path = join(dirname(project), folder, "同名父级", name);
      projects.push(path);
      await mkdir(path, { recursive: true });
      const dir = ordinarySessionDir(storage, path);
      await mkdir(dir);
      const timestamp = new Date().toISOString();
      const rows = [
        { type: "session", version: 3, id: "same-session", timestamp, cwd: path },
        { type: "message", id: "a", parentId: null, timestamp,
          message: { role: "user", content: [{ type: "text", text: folder }], timestamp: Date.now() } },
      ];
      await writeFile(join(dir, "same.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    }
    await writeFile(join(storage, "projects.json"), JSON.stringify({ projects }));
    await writeFile(join(storage, "desktop-spaces.json"), JSON.stringify(projects.map(project =>
      ({ kind: "session", project, session: "same.jsonl" }))));
  },
  async exercise({ cdp, click, evaluate, has, restartBridge, until, capture }) {
    const type = text => cdp("Input.insertText", { text });
    const matches = () => evaluate(`[...document.querySelectorAll("${results}")].map(row => row.innerText)`);
    const search = async (text, count) => {
      await click(".workbench-search");
      await until(() => has(".desktop-palette[open] input:focus"), "Command palette did not open");
      await click(".palette-scope nav button:last-child");
      await until(() => has('.palette-scope nav button:last-child[aria-pressed="true"]'), "No project scope");
      await type(text);
      await until(async () => (await matches()).length === count, "Wrong project matches for " + text);
    };
    const check = async (index, draft) => {
      await until(async () => await has(".new-chat:enabled") &&
        await evaluate('document.querySelector(".desktop-project-row button[title]")?.title') === projects[index] &&
        await evaluate('document.querySelector(".user-bubble")?.textContent') === folders[index] &&
        await evaluate(`document.querySelector("${field}")?.value`) === draft, "Wrong project, history or draft");
    };
    await until(() => has(".desktop-spaces button:first-child:enabled"), "Desktop not ready");
    await click(".desktop-spaces button:first-child");
    await until(() => has(".desktop-project-row"), "Initial project missing");
    await search(name, 2);
    const labels = await matches();
    for (const [i, folder] of folders.entries()) assert.ok(labels[i].includes(folder), "Duplicate project lacks its parent path");
    await capture("01-folders");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 520, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate("innerWidth === 390"), "Compact palette missing");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll("${results}")].map(row => row.title)`), projects);
    assert.ok(await evaluate(`[...document.querySelectorAll("${results}")].every(row => {
      const folder = row.querySelector(".palette-project-folder");
      return folder && folder.scrollWidth <= folder.clientWidth + 1 && folder.scrollHeight <= folder.clientHeight + 1;
    })`), "The distinguishing end of the project folder was clipped");
    await capture("02-wrap");
    await until(() => has(".app-sidebar.collapsed"), "Narrow window did not collapse the sidebar");
    await cdp("Emulation.clearDeviceMetricsOverride");
    await until(() => evaluate("innerWidth > 850"), "Wide viewport did not return");
    await click("#desktop-result-0");
    await until(async () => !await has(".desktop-palette[open]") && await has(".new-chat:enabled"), "Project not opened");
    // A wider window keeps the collapsed state until the user explicitly reopens the sidebar.
    if (await has(".app-sidebar.collapsed")) await click(".sidebar-brand button");
    await check(0, "");
    await click(field);
    await type("北区草稿");
    await search(projects[1], 1);
    for (const type of ["rawKeyDown", "keyUp"]) {
      await cdp("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    }
    await check(1, "");
    await click(field);
    await type("南区草稿");
    await search("north " + name, 1);
    await click("#desktop-result-0");
    await check(0, "北区草稿");
    const previous = await evaluate("performance.timeOrigin");
    await restartBridge();
    await cdp("Page.reload");
    await until(() => evaluate("performance.timeOrigin !== " + previous), "Page did not reload");
    await check(0, "北区草稿");
    await search(name, 2);
    assert.ok((await matches())[0].includes("当前项目"));
    await click("#desktop-result-1");
    await check(1, "南区草稿");
    console.log(JSON.stringify({ duplicateNames: true, pathSearch: true, isolatedDraftsAfterRestart: true }));
  },
});
