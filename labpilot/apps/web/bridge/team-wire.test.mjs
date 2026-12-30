import assert from "node:assert/strict";
import test from "node:test";
import { describeTeamTurn } from "../src/agent/team-wire.ts";

const message = (kind, text = "", turn = "current") => ({
  id: kind + text, turn, kind, name: "代码审查", text,
});

test("only the latest turn determines reply status after reconnect", () => {
  const history = [message("user", "", "prior"), message("answer", "", "prior"), message("user")];
  assert.equal(describeTeamTurn(history, false, "accepted"), "已提交，等待会话记录。");
  assert.equal(describeTeamTurn(history, true), "已提交，等待角色开始。");
  assert.equal(describeTeamTurn(history, false), "本轮尚无回复，可查看最新消息或重试。");
  history.push(message("progress", "正在回答点名追问。"));
  assert.equal(describeTeamTurn(history, true), "代码审查 · 正在回答点名追问。");
  history.push(message("answer"));
  assert.equal(describeTeamTurn(history, false), "本轮已收到 1 条回复。");
});

test("all-team replies distinguish partial failures, complete failure and cancellation", () => {
  const history = [message("user"), message("progress"), message("error", "所选模型没有完成回复。")];
  assert.equal(describeTeamTurn(history, false), "本轮回复失败。");
  assert.equal(describeTeamTurn([...history, message("discussion"), message("answer")], false), "已收到部分回复，部分调用失败。");
  assert.equal(describeTeamTurn([...history, message("error", "用户已取消团队任务。"), message("report", "主动汇报")], false), "本轮已取消。");
  assert.equal(describeTeamTurn([], false), undefined);
});
