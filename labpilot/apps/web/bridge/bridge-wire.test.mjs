import assert from "node:assert/strict";
import test from "node:test";
import { encodeCommand, MAX_COMMAND_BYTES } from "../src/agent/bridge-wire.ts";

test("count exact wire bytes, including the request id, escapes and supplementary characters", () => {
  const prompt = { type: "prompt", id: "83", message: "请核对🧪\n\"" };
  const expected = JSON.stringify(prompt);
  assert.equal(encodeCommand(prompt), expected);
  prompt.message += "a".repeat(MAX_COMMAND_BYTES - Buffer.byteLength(expected));
  assert.equal(Buffer.byteLength(encodeCommand(prompt)), MAX_COMMAND_BYTES);
  prompt.message += "b";
  assert.ok(JSON.stringify(prompt).length < MAX_COMMAND_BYTES);
  assert.throws(() => encodeCommand(prompt), /2 MiB/);
});

test("base64 data from all attachments counts, and a rejected draft is unchanged", () => {
  const image = Object.freeze({ type: "image", mimeType: "image/png", data: "A".repeat(1024 * 1024) });
  const draft = Object.freeze({ type: "prompt", message: "对照这两张图", id: "7", images: Object.freeze([image, image]) });
  assert.throws(() => encodeCommand(draft), /减少图片/);
  assert.equal(draft.images.length, 2);
  const smaller = { ...draft, images: [image] };
  assert.equal(encodeCommand(smaller), JSON.stringify(smaller));
});
