import { checkedArtwork, type SpotlightAttachment } from "./spotlight-delivery.js";
import { canonicalDiscordIdentifier } from "./gallery-ingest-auth.js";
import { readNoticeJsonResponse, type NoticeFetch } from "./community-notices.js";

// A separate one-shot transport avoids the SDK's automatic POST retries.
export function createNoticeSender(options: {
  apiOrigin: string;
  botToken: string;
  botUserId: () => string | undefined;
  fetch?: NoticeFetch;
}) {
  const origin = new URL(options.apiOrigin);
  if (origin.protocol !== "https:" || origin.origin !== options.apiOrigin || origin.username || origin.password || origin.port) {
    throw new Error("Community notice API origin is invalid.");
  }
  const request = options.fetch ?? fetch;
  return async (channelId: string, content: string, nonce: string, attachment?: SpotlightAttachment): Promise<{ id: string; channelId: string }> => {
    const botId = canonicalDiscordIdentifier(options.botUserId());
    if (!canonicalDiscordIdentifier(channelId) || !botId || !content || content.length > 2000 ||
      !/^[0-9a-f]{25}$/u.test(nonce)) throw new Error("Community notice dispatch is invalid.");
    const recipient = attachment?.recipient;
    if (recipient !== undefined) {
      if (!canonicalDiscordIdentifier(recipient) || recipient === botId || /[<>@]/u.test(content)) {
        throw new Error("Spotlight recipient is invalid.");
      }
      content += "\n<@" + recipient + ">";
      if (content.length > 2000) throw new Error("Spotlight is too long.");
    }
    const payload = { content, allowed_mentions: recipient
      ? { parse: [], users: [recipient], roles: [], replied_user: false }
      : { parse: [] }, nonce, enforce_nonce: true };
    const headers = new Headers({ authorization: `Bot ${options.botToken}` });
    let body: string | FormData;
    if (attachment) {
      const filename = "lotus-spotlight.webp";
      body = new FormData();
      body.set("payload_json", JSON.stringify({ ...payload, attachments: [
        { id: 0, filename, description: "A winking mochi on a pink lotus beneath a crescent moon and bamboo." },
      ] }));
      body.set("files[0]", new Blob([checkedArtwork(attachment.image)], { type: "image/webp" }), filename);
    } else {
      headers.set("content-type", "application/json");
      body = JSON.stringify(payload);
    }
    const signal = AbortSignal.timeout(5000);
    const response = await request(`${origin.origin}/api/v10/channels/${channelId}/messages`, {
      method: "POST", redirect: "error", signal,
      headers, body,
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error("Community notice dispatch needs reconciliation.");
    }
    const value = await readNoticeJsonResponse(response, 16_384, signal) as {
      id?: unknown; channel_id?: unknown; content?: unknown; nonce?: unknown;
      attachments?: Array<{ filename?: string; size?: number }>;
      mentions?: Array<{ id?: string }>;
      author?: { id?: unknown; bot?: unknown };
    };
    if (!value || !canonicalDiscordIdentifier(value.id) || value.channel_id !== channelId ||
      value.author?.id !== botId || value.author.bot !== true || value.content !== content || value.nonce !== nonce) {
      throw new Error("Community notice acknowledgement needs reconciliation.");
    }
    if (attachment && (value.attachments?.length !== 1 ||
      value.attachments[0]?.filename !== "lotus-spotlight.webp" || value.attachments[0]?.size !== attachment.image.byteLength ||
      (recipient && (value.mentions?.length !== 1 || value.mentions[0]?.id !== recipient)))) {
      throw new Error("Spotlight acknowledgement needs reconciliation.");
    }
    return { id: value.id as string, channelId };
  };
}
