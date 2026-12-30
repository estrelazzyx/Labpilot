import { createDecipheriv, createHash } from "node:crypto";
import { cachedPlatformToken, decodeBase64, freshSeconds, platformRequest, secureEqual, textId } from "./bot-platform-http.mjs";

const tokens = new WeakMap();

function decrypt(rawBody, secret) {
  const envelope = JSON.parse(rawBody);
  const encrypted = decodeBase64(envelope?.encrypt);
  if (!encrypted || encrypted.length < 32 || encrypted.length % 16 !== 0) return;
  const key = createHash("sha256").update(secret).digest();
  const decipher = createDecipheriv("aes-256-cbc", key, encrypted.subarray(0, 16));
  const data = Buffer.concat([decipher.update(encrypted.subarray(16)), decipher.final()]);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
}

export const feishu = {
  bindingKey(config) {
    return [config.appId, config.tenantKey, config.channel];
  },

  validateConfig(config) {
    return textId(config.appId) && textId(config.tenantKey) && textId(config.channel)
      && typeof config.secret === "string" && Boolean(config.secret)
      && typeof config.token === "string" && Boolean(config.token)
      && typeof config.verificationToken === "string" && Boolean(config.verificationToken)
      && (config.botOpenId === undefined || textId(config.botOpenId));
  },

  decode({ headers, rawBody }, config, now) {
    const timestamp = headers["x-lark-request-timestamp"];
    const nonce = headers["x-lark-request-nonce"];
    const signature = headers["x-lark-signature"];
    if (signature !== undefined && (!freshSeconds(timestamp, now) || typeof nonce !== "string" || !/^[\x21-\x7e]{1,128}$/.test(nonce)
      || !secureEqual(signature, createHash("sha256").update(timestamp + nonce + config.secret).update(rawBody).digest("hex")))) return;
    let payload;
    try {
      payload = decrypt(rawBody, config.secret);
    } catch {
      return;
    }
    if (payload?.type === "url_verification" && secureEqual(payload.token, config.verificationToken)
      && typeof payload.challenge === "string" && payload.challenge.length > 0 && payload.challenge.length <= 256) {
      return { response: { status: 200, body: { challenge: payload.challenge } } };
    }
    if (signature === undefined || !secureEqual(payload?.header?.token, config.verificationToken)
      || payload.header.app_id !== config.appId || payload.header.tenant_key !== config.tenantKey) return;
    return { payload };
  },

  normalize(payload, config, now) {
    const { header, event } = payload;
    const { message, sender } = event ?? {};
    const user = sender?.sender_id?.open_id;
    const created = Number(message?.create_time);
    if (payload.schema !== "2.0" || header.event_type !== "im.message.receive_v1" || message?.message_type !== "text"
      || sender?.sender_type !== "user" || (sender.tenant_key && sender.tenant_key !== config.tenantKey)
      || !textId(user) || !textId(message.message_id) || !textId(message.chat_id)
      || !Number.isSafeInteger(created) || created < now - 86400000 || created > now + 300000
      || typeof message.content !== "string") return;
    const group = message.chat_type === "group";
    const mention = group && config.botOpenId && Array.isArray(message.mentions)
      ? message.mentions.find(item => item?.id?.open_id === config.botOpenId && /^@_user_\d+$/.test(item.key)) : undefined;
    if (group ? !mention : message.chat_type !== "p2p") return;
    let text;
    try {
      text = JSON.parse(message.content)?.text;
    } catch {
      return;
    }
    if (typeof text !== "string") return;
    if (mention) text = text.split(mention.key).join("").trim();
    return {
      event: message.message_id, channel: message.chat_id, sender: user,
      thread: textId(message.root_id) ? message.root_id : (group ? message.message_id : ""),
      replyTo: message.message_id, group, text,
    };
  },

  acknowledge() {
    return { status: 200, body: {} };
  },

  async deliver(fetcher, config, message, text) {
    const token = await cachedPlatformToken(tokens, config, async () => {
      const response = await platformRequest(fetcher, "https://accounts.feishu.cn/oauth/v3/token", {
        body: { grant_type: "client_credentials", client_id: config.appId, client_secret: config.token },
      });
      const data = await response.json();
      if (data.code !== 0) throw new Error("Feishu token request failed.");
      return { token: data.access_token, expiresIn: data.expires_in };
    });
    const response = await platformRequest(fetcher, "https://open.feishu.cn/open-apis/im/v1/messages/" + message.replyTo + "/reply", {
      headers: { authorization: "Bearer " + token },
      body: {
        msg_type: "text", content: JSON.stringify({ text }), reply_in_thread: message.group,
        uuid: createHash("sha256").update(message.replyTo).digest("hex").slice(0, 48),
      },
    });
    if ((await response.json()).code !== 0) throw new Error("Feishu refused the reply.");
  },
};
