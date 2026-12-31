// Match the bridge's WebSocket message limit, including JSON escaping and base64 attachments.
export const MAX_COMMAND_BYTES = 2 * 1024 * 1024;

export function encodeCommand(command: object): string {
  const payload = JSON.stringify(command);
  // A UTF-16 code unit takes at most three UTF-8 bytes. Skip encoding small requests.
  if (payload.length * 3 > MAX_COMMAND_BYTES &&
    (payload.length > MAX_COMMAND_BYTES || new TextEncoder().encode(payload).byteLength > MAX_COMMAND_BYTES)) {
    throw new Error("消息编码后超过 2 MiB，请缩短文字或减少图片后重试。");
  }
  return payload;
}
