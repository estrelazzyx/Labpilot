import assert from "node:assert/strict";
import { runTeamBrowser } from "./team-browser.fixture.mjs";

await runTeamBrowser({
  fixtureName: "team-drawer", captures: process.env.LABPILOT_TEAM_DRAWER_CAPTURES,
  onModel() { assert.fail("Navigating team settings must not send messages"); },
  async exercise({ cdp, click, has, evaluate, until, capture }) {
    const toggle = ".sidebar-brand button";
    const team = '.team-switcher select[aria-label="当前团队"]';
    const role = '.team-member-picker [aria-label="私聊 数据审查"]';
    const name = ".team-editor-grid > label input";
    const waitFor = css => until(() => has(css), "Missing " + css);
    const openDrawer = async () => {
      if (await has(".app-sidebar.collapsed")) await click(toggle);
      await waitFor(".desktop-team-navigation .team-provider-links");
    };
    const edit = async (selector, field, compact) => {
      await openDrawer();
      if (!await has(".team-provider-links[open]")) await click(".team-provider-links summary");
      await click(".team-provider-links .team-actions " + selector);
      await waitFor(field);
      assert.ok(await has(".chat-shell:not([inert])"), "Team management is still covered by the drawer");
      assert.equal(await has(".app-sidebar.collapsed"), compact);
      await waitFor(field + ":focus");
      for (const control of [field, ".team-editor > header button"]) {
        assert.ok(await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(control)});
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })()`), "Unreachable editor control " + control);
      }
    };
    await waitFor(".team-empty .team-template-open:enabled");
    await click(".team-empty .team-template-open");
    await waitFor('[aria-label="数据审查模板模型"]');
    await click(".team-research-template button[type=submit]");
    await waitFor(".team-draft textarea:enabled");
    for (const width of [700, 850, 851]) {
      const compact = width <= 850;
      await cdp("Emulation.setDeviceMetricsOverride", { width, height: width === 700 ? 492 : 640,
        deviceScaleFactor: 1, mobile: false });
      await until(() => evaluate("innerWidth === " + width), "Viewport did not resize");
      if (compact) await waitFor(".app-sidebar.collapsed");
      await edit("button:first-child", name, compact);
      await capture("new-team-" + width);
      await evaluate('document.querySelector(".team-editor").scrollTop = 10000');
      await edit("button:nth-child(2)", name, compact);
      assert.equal(await evaluate('document.querySelector(".team-editor").scrollTop'), 0);
      await click(".team-editor > header button");
      await waitFor(".team-chat-heading:focus");
      await waitFor(".team-draft textarea:enabled");
      await edit("button:nth-child(2)", name, compact);
      assert.ok(await evaluate('document.querySelector(".team-editor-grid > label input").value.length > 0'));
      await click(".team-editor > header button");
      await waitFor(".team-chat-heading:focus");
      await waitFor(".team-draft textarea:enabled");
      if (!compact) continue;
      await edit(".team-template-open", ".team-research-template > header button", true);
      await click(".team-editor > header button");
      await waitFor(".team-chat-heading:focus");
      for (const target of [team, role, toggle]) {
        await openDrawer();
        await waitFor(".chat-shell[inert]");
        await evaluate("document.querySelector(" + JSON.stringify(target) + ").focus()");
        await waitFor(target + ":focus");
        await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",
          { key: "Escape", bubbles: true, isComposing: true }))`);
        assert.ok(await has(".chat-shell[inert]"), "Composition dismissed the drawer");
        for (const type of ["rawKeyDown", "keyUp"]) {
          await cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        }
        await waitFor(".app-sidebar.collapsed .sidebar-brand button:focus");
        assert.ok(await has(".chat-shell:not([inert])"));
      }
    }
    console.log(JSON.stringify({ widths: [700, 850, 851], editors: true, portalEscape: true, composing: true }));
  },
});
