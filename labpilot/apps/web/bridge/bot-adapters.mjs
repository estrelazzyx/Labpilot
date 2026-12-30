import { createHmac } from "node:crypto";
import { discord } from "./bot-discord.mjs";
import { feishu } from "./bot-feishu.mjs";
import { freshSeconds, platformRequest, secureEqual, textId } from "./bot-platform-http.mjs";
import { wecom } from "./bot-wecom.mjs";
const integerId = value => Number.isSafeInteger(value) && value !== 0;
const slackTimestamp = value => typeof value === "string" && /^\d{1,16}\.\d{1,12}$/.test(value);

async function sendJson(fetcher, url, body, headers) {
  const response = await platformRequest(fetcher, url, { body, headers });
  if (!(await response.json()).ok) throw new Error("Platform rejected the reply.");
}

export const telegram = {
  verify(headers, _body, secret) {
    return secureEqual(headers["x-telegram-bot-api-secret-token"], secret);
  },

  normalize(payload, _config, now) {
    const message = payload?.message;
    if (!integerId(payload?.update_id) || !integerId(message?.chat?.id) || !integerId(message?.from?.id)
      || !integerId(message?.message_id) || !integerId(message?.date)
      || message.date < now / 1000 - 86400 || message.date > now / 1000 + 300
      || message.from.is_bot || message.sender_chat
      || typeof message.text !== "string") return;
    return {
      event: String(payload.update_id), channel: String(message.chat.id), sender: String(message.from.id),
      thread: integerId(message.message_thread_id) ? String(message.message_thread_id) : "",
      replyTo: message.message_id, text: message.text,
    };
  },

  deliver(fetcher, config, message, text) {
    return sendJson(fetcher, `https://api.telegram.org/bot${config.token}/sendMessage`, {
      chat_id: message.channel, text,
      ...(message.thread ? { message_thread_id: Number(message.thread) } : {}),
      reply_parameters: { message_id: message.replyTo },
      link_preview_options: { is_disabled: true },
    });
  },

  validateConfig(config) {
    return typeof config.secret === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(config.secret)
      && typeof config.token === "string" && /^\d+:[A-Za-z0-9_-]+$/.test(config.token);
  },
};

export const slack = {
  verify(headers, body, secret, now) {
    const timestamp = headers["x-slack-request-timestamp"];
    if (!freshSeconds(timestamp, now)) return false;
    const signature = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:`).update(body).digest("hex");
    return secureEqual(headers["x-slack-signature"], signature);
  },

  challenge(payload) {
    return payload?.type === "url_verification" && typeof payload.challenge === "string" && payload.challenge.length <= 256
      ? { challenge: payload.challenge } : undefined;
  },

  normalize(payload, config) {
    const event = payload?.event;
    if (payload?.type !== "event_callback" || payload.team_id !== config.teamId || payload.api_app_id !== config.appId
      || !textId(payload.event_id) || !textId(event?.channel) || !textId(event?.user)
      || !slackTimestamp(event.ts) || (event.thread_ts !== undefined && !slackTimestamp(event.thread_ts))
      || event.bot_id || event.subtype || typeof event.text !== "string") return;
    if (event.type !== "app_mention" && !(event.type === "message" && event.channel_type === "im")) return;
    return {
      event: payload.event_id, channel: event.channel, sender: event.user, thread: event.thread_ts ?? event.ts,
      text: event.text.replace(/^<@[A-Z0-9]+>\s*/, ""),
    };
  },

  deliver(fetcher, config, message, text) {
    return sendJson(fetcher, "https://slack.com/api/chat.postMessage", {
      channel: message.channel, thread_ts: message.thread, text, mrkdwn: false, unfurl_links: false, unfurl_media: false,
    }, { authorization: `Bearer ${config.token}` });
  },

  validateConfig(config) {
    return typeof config.secret === "string" && Boolean(config.secret) && typeof config.token === "string"
      && /^xoxb-[A-Za-z0-9-]+$/.test(config.token) && textId(config.teamId) && textId(config.appId);
  },
};

export const botAdapters = new Map([
  ["telegram", telegram], ["slack", slack], ["discord", discord], ["feishu", feishu], ["wecom", wecom],
]);
