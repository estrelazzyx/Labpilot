import assert from "node:assert/strict";
import test from "node:test";
import { teamFindMatches } from "../src/team-find.ts";

test("conversation search treats punctuation literally and preserves display order", () => {
  const messages = [{ id: "one", text: "CSV [Q] [q]" }, { id: "two", text: "无关的 Q" }, { id: "three", text: "再次 [Q]" }];
  const { count, byMessage } = teamFindMatches(messages, "[q]");
  assert.equal(count, 3);
  assert.deepEqual([...byMessage.keys()], ["one", "three"]);
  assert.deepEqual(byMessage.get("one").filter(part => part.match !== undefined), [{ text: "[Q]", match: 0 }, { text: "[q]", match: 1 }]);
  assert.equal(teamFindMatches(messages, "\\").count, 0);
});
