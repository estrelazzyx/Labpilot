import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "team-draft-selection",
  onModel() { assert.fail("Editing a draft should not call a model"); },
  async exercise({ click, has, input, evaluate, until }) {
    const field = ".team-draft textarea";
    const member = '.desktop-team-navigation .team-member-picker [aria-label="私聊 数据审查"]';
    const waitFor = selector => until(() => has(selector), "Missing " + selector);
    const read = () => evaluate(`(() => {
      const input = document.querySelector(".team-draft textarea");
      return input && { value: input.value, focused: input === document.activeElement,
        selection: [input.selectionStart, input.selectionEnd, input.selectionDirection] };
    })()`);
    await waitFor(".team-empty .team-template-open:enabled");
    await click(".team-empty .team-template-open");
    await waitFor('[aria-label="数据审查模板模型"]');
    await click(".team-research-template button[type=submit]");
    await waitFor(field + ":enabled");
    const group = "整理课题资料，明天讨论并记录结果。";
    const personal = "私聊草稿";
    await input(field, group);
    const selections = [[2, 9, "backward"], [6, 6, "none"], [0, 4, "forward"]];
    for (const [index, selection] of selections.entries()) {
      await waitFor(member + ":enabled");
      await click(field);
      await evaluate(`document.querySelector(".team-draft textarea").setSelectionRange(...${JSON.stringify(selection)})`);
      const before = await read();
      assert.equal(before.value, group);
      assert.deepEqual(before.selection.slice(0, 2), selection.slice(0, 2));
      await click(member);
      await waitFor(".team-private-heading");
      await waitFor(field + ":enabled");
      await until(async () => (await read())?.value === (index ? personal : ""), "Unexpected private draft");
      if (!index) await input(field, personal);
      await click(".team-return-group:enabled");
      await until(async () => await has(field + ":enabled") && (await read())?.value === group, "Group draft missing");
      const after = await read();
      assert.deepEqual(after.selection, before.selection, "The group draft lost its selection");
      assert.equal(after.focused, false, "Restoring a selection must not steal focus from navigation");
    }
    console.log(JSON.stringify({ selections: selections.length, privateIsolated: true, modelCalls: 0 }));
  },
});
