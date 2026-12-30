import { createDecipheriv, createHash } from "node:crypto";
import { cachedPlatformToken, decodeBase64, freshSeconds, limitReply, platformRequest, secureEqual, textId } from "./bot-platform-http.mjs";

const tokens = new WeakMap();
const success = { status: 200, body: "success" };

// The application callback contains a flat <xml> record. Accept only simple
// fields and CDATA. Reject declarations, external entities, and duplicate tags.
function xmlFields(xml) {
  const root = /^\s*(?:<\?xml version="1\.0"(?: encoding="UTF-8")?\?>\s*)?<xml>([\s\S]*)<\/xml>\s*$/.exec(xml);
  if (!root) return;
  const source = root[1];
  const fields = new Map();
  const field = /\s*<([A-Za-z][A-Za-z0-9_]*)>(?:<!\[CDATA\[((?:(?!\]\]>)[\s\S])*)\]\]>|([^<]*))<\/\1>/y;
  let offset = 0;
  while (offset < source.length) {
    field.lastIndex = offset;
    const match = field.exec(source);
    if (!match) return source.slice(offset).trim() ? undefined : fields;
    if (fields.has(match[1])) return;
    const encoded = match[3];
    if (encoded && /&(?!(?:lt|gt|amp|quot|apos);)/.test(encoded)) return;
    const entities = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
    fields.set(match[1], match[2] ?? encoded.replace(/&(lt|gt|amp|quot|apos);/g, (_, name) => entities[name]));
    offset = field.lastIndex;
  }
  return fields;
}

function decrypt(cipher, config) {
  const encrypted = decodeBase64(cipher);
  if (!encrypted?.length || encrypted.length % 32 !== 0) return;
  const key = decodeBase64(config.encodingAESKey + "=");
  const decipher = createDecipheriv("aes-256-cbc", key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const data = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  const pad = data.at(-1);
  if (pad < 1 || pad > 32 || data.length - pad < 20
    || !data.subarray(-pad).every(byte => byte === pad)) return;
  const end = data.length - pad;
  const messageEnd = 20 + data.readUInt32BE(16);
  if (messageEnd > end || !secureEqual(data.subarray(messageEnd, end).toString("utf8"), config.corpId)) return;
  return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(20, messageEnd));
}

const agentId = value => typeof value === "string" && /^[1-9]\d{0,9}$/.test(value);

export const wecom = {
  acceptsGet: true,

  bindingKey(config) {
    return [config.corpId, config.agentId];
  },

  validateConfig(config) {
    return textId(config.corpId) && agentId(config.agentId) && config.channel === config.agentId
      && typeof config.secret === "string" && /^[A-Za-z0-9]{1,32}$/.test(config.secret)
      && typeof config.token === "string" && Boolean(config.token)
      && typeof config.encodingAESKey === "string" && decodeBase64(config.encodingAESKey + "=")?.length === 32
      && Array.isArray(config.senders) && config.senders.length > 0 && config.senders.every(textId);
  },

  decode({ method, query, rawBody }, config, now) {
    const timestamp = query.get("timestamp");
    const nonce = query.get("nonce");
    const signature = query.get("msg_signature");
    if (!["timestamp", "nonce", "msg_signature"].every(name => query.getAll(name).length === 1)
      || !freshSeconds(timestamp, now) || typeof nonce !== "string" || !/^[\x21-\x7e]{1,128}$/.test(nonce)) return;
    const handshake = method === "GET";
    if (handshake && query.getAll("echostr").length !== 1) return;
    let privateText;
    try {
      const cipher = handshake ? query.get("echostr") : xmlFields(new TextDecoder("utf-8", { fatal: true }).decode(rawBody))?.get("Encrypt");
      if (!cipher || cipher.length > 64 * 1024) return;
      const expected = createHash("sha1").update([config.secret, timestamp, nonce, cipher].sort().join("")).digest("hex");
      if (!secureEqual(signature, expected)) return;
      privateText = decrypt(cipher, config);
    } catch {
      return;
    }
    if (!privateText) return;
    if (handshake) return { response: { status: 200, body: privateText } };
    const payload = xmlFields(privateText);
    if (!payload || payload.get("ToUserName") !== config.corpId || payload.get("AgentID") !== config.agentId) return;
    return { payload };
  },

  normalize(payload, config, now) {
    const user = payload.get("FromUserName");
    const event = payload.get("MsgId");
    const timestamp = Number(payload.get("CreateTime"));
    if (payload.get("MsgType") !== "text" || payload.has("ChatId") || payload.has("ChatID")
      || !textId(user) || !event || !/^\d{1,24}$/.test(event)
      || !Number.isSafeInteger(timestamp) || timestamp < now / 1000 - 86400 || timestamp > now / 1000 + 300
      || typeof payload.get("Content") !== "string") return;
    return { event, channel: config.agentId, sender: user, thread: "", text: payload.get("Content") };
  },

  acknowledge() {
    return success;
  },

  async deliver(fetcher, config, message, text) {
    const access = await cachedPlatformToken(tokens, config, async () => {
      const url = new URL("https://qyapi.weixin.qq.com/cgi-bin/gettoken");
      url.search = new URLSearchParams({ corpid: config.corpId, corpsecret: config.token });
      const response = await platformRequest(fetcher, url, { method: "GET" });
      const data = await response.json();
      if (data.errcode !== 0) throw new Error("WeCom token request failed.");
      return { token: data.access_token, expiresIn: data.expires_in };
    });
    const url = new URL("https://qyapi.weixin.qq.com/cgi-bin/message/send");
    url.searchParams.set("access_token", access);
    const response = await platformRequest(fetcher, url, {
      body: { touser: message.sender, msgtype: "text", agentid: Number(config.agentId), text: { content: limitReply(text, 2048) } },
    });
    const data = await response.json();
    if (data.errcode !== 0 || data.invaliduser || data.unlicenseduser) throw new Error("WeCom refused the reply.");
  },
};
