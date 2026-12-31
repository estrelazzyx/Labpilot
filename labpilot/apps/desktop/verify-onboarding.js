const until = async (predicate, description) => {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(description);
};
const byText = (root, text) => [...root.querySelectorAll("button")].find(button => button.textContent.trim() === text);
const fill = (field, value) => {
  if (!field) throw new Error("Could not find the setup input");
  Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype :
    HTMLInputElement.prototype, "value").set.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const edit = async (field, value) => {
  fill(field, value);
  await new Promise(resolve => setTimeout(resolve, 60));
};
const setup = () => document.querySelector(".first-model-setup[open]");
const ordinary = () => document.querySelector(".desktop-dialogue-surface:not([hidden])");
const model = () => document.querySelector('button[aria-label="对话模型"]');
const assertOrdinary = () => {
  if (!ordinary() || document.querySelector(".desktop-team-surface:not([hidden]), .workbench-reports")) {
    throw new Error("Team controls appeared in ordinary chat");
  }
  if (!document.querySelector('.desktop-spaces button[aria-label="普通对话"][aria-pressed=true]')) {
    throw new Error("Ordinary chat is not the selected workspace");
  }
};
const submit = async prompt => {
  assertOrdinary();
  fill(ordinary().querySelector("textarea"), prompt);
  const send = () => ordinary().querySelector('button[aria-label="发送消息"]');
  await until(() => send() && !send().disabled, "The configured ordinary model was not ready to send");
  send().click();
  const answer = "本地首个模型已回复 · " + prompt;
  const matching = () => [...ordinary().querySelectorAll(".assistant-message")].filter(row => row.textContent.includes(answer));
  await until(() => matching().length === 1 && send(), "The loopback reply did not appear and settle");
  return answer;
};

if (mode === "offline-example") {
  const dialog = () => document.querySelector(".offline-research-example[open]");
  if (stage === "example-review") {
    const trigger = () => ordinary()?.querySelector(".offline-example-trigger");
    await until(trigger, "Missing offline example on blank setup");
    if (!ordinary().querySelector(".first-model-trigger")) throw new Error("The real setup entry is also required");
    trigger().click();
    await until(dialog, "Example dialog did not open");
    const cards = [...dialog().querySelectorAll(".material-claims > li")];
    if (cards.length !== 2 || cards[0].dataset.assessment !== "conflict" || cards[1].dataset.assessment !== "insufficient") {
      throw new Error("Example statuses did not render");
    }
    for (const [index, card] of cards.entries()) {
      card.querySelector("article button").click();
      await until(() => card.querySelector("article mark")?.textContent.includes(index ? "60" : "200"),
        "Approved inline reference did not open");
    }
    return { claims: 2, openedReferences: 2, blankConfiguration: true };
  }
  byText(dialog(), "返回模型设置").click();
  await until(() => setup() && !dialog(), "Setup did not reopen");
  return { returnedToSetup: true };
}

if (mode === "baseline") {
  const settings = () => document.querySelector(".settings-dialog[open]");
  if (stage === "open") {
    await until(() => ordinary() && model()?.textContent.includes("选择模型") &&
      document.querySelector(".desktop-spaces button:not([disabled])"), "Expected the empty 0.9 profile");
    assertOrdinary();
    byText(ordinary(), "尚未配置模型 · 打开模型设置").click();
    await until(() => settings()?.querySelector(".provider-list-panel")?.textContent.includes("还没有自定义供应商"), "Old settings did not load");
    return { entry: "composer footer opens the full advanced provider editor" };
  }
  if (stage === "invalid") {
    await edit(settings().querySelector('[placeholder="my-provider"]'), "native-fixture");
    await edit(settings().querySelector('[placeholder="https://api.example.com/v1"]'), address);
    await edit(settings().querySelector('[placeholder="gpt-4.1"]'), "native-first-010");
    await edit(settings().querySelector('input[type="password"]'), "fixture-only-placeholder-010");
    byText(settings(), "保存供应商").click();
    await until(() => settings().querySelector(".settings-error")?.textContent.includes("Provider name is required"),
      "The omitted provider display name did not produce the expected 0.9 error");
    settings().querySelector(".settings-error").scrollIntoView({ block: "center" });
    return { error: "Provider name is required.", location: "form footer" };
  }
  if (stage === "save") {
    fill(settings().querySelector('[placeholder="My Provider"]'), "本地基线供应商");
    byText(settings(), "保存供应商").click();
    await until(() => settings().querySelector(".provider-row:not(.add)")?.textContent.includes("本地基线供应商"), "Old provider save did not settle");
    byText(settings(), "返回工作区").click();
    await until(() => model()?.textContent.includes("native-first-010") || model()?.textContent.includes("选择模型"), "Old model picker did not appear");
    if (!model().textContent.includes("native-first-010")) {
      model().click();
      const choice = () => [...ordinary().querySelectorAll(".composer-options .dropdown button")].find(row => row.textContent.includes("native-first-010"));
      await until(choice, "Old provider was saved but no model choice was available");
      choice().click();
    }
    return { displayNameRequired: true };
  }
  if (stage === "restart") {
    await until(() => ordinary() && model()?.textContent.includes("native-first-010"), "The 0.9 model did not reopen");
    await until(() => ordinary().textContent.includes("基线模型验收-010"), "The 0.9 conversation did not reopen");
  }
  return { answer: await submit(stage === "restart" ? "重开模型验收-010" : "基线模型验收-010") };
}

if (stage === "open") {
  const trigger = () => ordinary()?.querySelector("button.first-model-trigger");
  await until(() => trigger() && !trigger().disabled, "The empty ordinary chat did not expose a setup entry");
  assertOrdinary();
  trigger().click();
  await until(() => setup()?.querySelector("#first-model-address") === document.activeElement, "The setup form did not focus its first input");
  setup().dispatchEvent(new Event("cancel", { cancelable: true }));
  await until(() => !setup() && trigger() === document.activeElement, "Closing setup did not restore focus");
  trigger().click();
  await until(() => setup() && !setup().querySelector("#first-model-address").value, "Setup did not reopen blank");
  return { emptyFirstLaunch: true, ordinaryOnly: true, exitAndReopen: true };
}
if (stage === "invalid") {
  fill(setup().querySelector("#first-model-address"), "http://127.0.0.1:not-a-port/v1");
  byText(setup(), "保存并使用").click();
  await until(() => setup().querySelector("#first-model-address-error") && setup().querySelector("#first-model-id-error"),
    "Invalid inputs did not receive per-field feedback");
  return { invalidAddress: true, missingModel: true, noSuccessOnInvalid: Boolean(setup()) };
}
if (stage === "unavailable") {
  await edit(setup().querySelector("#first-model-address"), address);
  await edit(setup().querySelector("#first-model-id"), "native-first-010");
  byText(setup(), "保存并使用").click();
  await until(() => setup()?.querySelector("[role=alert]")?.textContent.includes("配置已保存，模型尚不可用"),
    "Missing credentials did not surface as saved but unavailable");
  if (!byText(setup(), "保存并使用").disabled || !ordinary().querySelector(".send-button").disabled) {
    throw new Error("The unsupported credential state exposed a second save or Send");
  }
  return { savedButUnavailable: true, ordinarySendDisabled: true, automaticRequest: false };
}
if (stage === "save") {
  await edit(setup().querySelector("#first-model-address"), address);
  await edit(setup().querySelector("#first-model-id"), "native-first-010");
  await edit(setup().querySelector('input[type="password"]'), "fixture-only-placeholder-010");
  byText(setup(), "保存并使用").click();
  await until(() => !setup() && model()?.textContent.includes("native-first-010"), "Saving did not activate the exact configured model");
  return { automaticDisplayName: true, selectedModel: "native-first-010" };
}
if (stage === "restart") {
  await until(() => model()?.textContent.includes("native-first-010"), "Model did not remain ready after reopening");
  if (setup() || ordinary().querySelector(".first-model-trigger")) throw new Error("Configured users still see first-model setup");
  await until(() => ordinary().textContent.includes("首次模型验收-010"), "First conversation was not restored");
}
return { answer: await submit(stage === "restart" ? "重开模型验收-010" : "首次模型验收-010") };
