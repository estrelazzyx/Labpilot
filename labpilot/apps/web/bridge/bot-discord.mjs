import { createPublicKey, verify } from "node:crypto";
import { freshSeconds, limitReply, platformRequest } from "./bot-platform-http.mjs";

const snowflake = value => typeof value === "string" && /^\d{1,20}$/.test(value);
const deferred = { status: 200, body: { type: 5, data: { flags: 64 } } };

export const discord = {
  bindingKey(config) {
    return [config.appId, config.guildId, config.channel];
  },

  validateConfig(config) {
    return snowflake(config.appId) && snowflake(config.guildId) && snowflake(config.channel)
      && typeof config.publicKey === "string" && /^[a-fA-F0-9]{64}$/.test(config.publicKey);
  },

  decode({ headers, rawBody }, config, now) {
    const timestamp = headers["x-signature-timestamp"];
    const signature = headers["x-signature-ed25519"];
    if (!freshSeconds(timestamp, now) || typeof signature !== "string" || !/^[a-fA-F0-9]{128}$/.test(signature)) return;
    // Ed25519 SPKI encodes the raw 32-byte application key after this fixed DER prefix.
    const key = createPublicKey({ key: Buffer.from("302a300506032b6570032100" + config.publicKey, "hex"), format: "der", type: "spki" });
    if (!verify(null, Buffer.concat([Buffer.from(timestamp), rawBody]), key, Buffer.from(signature, "hex"))) return;
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { response: { status: 400 } };
    }
    if (payload?.type === 1) return { response: { status: 200, body: { type: 1 } } };
    if (payload?.application_id !== config.appId) return;
    return { payload, deadline: Number(timestamp) * 1000 + 14 * 60 * 1000 };
  },

  normalize(payload, config) {
    const { data, member } = payload;
    if (payload.type !== 2 || payload.guild_id !== config.guildId || data?.type !== 1 || data.name !== "labpilot"
      || !snowflake(payload.id) || !snowflake(payload.channel_id) || !snowflake(member?.user?.id) || member.user.bot
      || typeof payload.token !== "string" || !/^[A-Za-z0-9._-]{1,256}$/.test(payload.token)
      || !Array.isArray(data.options) || data.options.length !== 1) return;
    const [option] = data.options;
    if (option?.name !== "question" || option.type !== 3 || typeof option.value !== "string") return;
    return {
      event: payload.id, channel: payload.channel_id, sender: member.user.id,
      thread: "", interactionToken: payload.token, text: option.value,
    };
  },

  acknowledge() {
    return deferred;
  },

  reject(payload, reason) {
    if (payload.type !== 2) return { status: 400 };
    const content = reason === "busy" ? "LabPilot 正忙，请稍后重新提交。" : "此命令或使用范围未获授权。";
    return { status: 200, body: { type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } } };
  },

  async deliver(fetcher, config, message, text) {
    await platformRequest(fetcher, "https://discord.com/api/v10/webhooks/" + config.appId + "/" + message.interactionToken + "/messages/@original", {
      method: "PATCH",
      headers: { "user-agent": "DiscordBot (https://github.com/earendil-works/pi, 0.1.0)" },
      body: { content: limitReply(text, 2000), allowed_mentions: { parse: [] } },
    });
  },
};
