// Private integration harness. No env switch, provider transport or Deno.serve.
// The deployed entry point stays dormant pending a single-writer cutover.
import { createReaperDiscordInteractionsHandler } from "../reaper-discord-interactions/index.ts";
import { type GuildCommand, guildCommands } from "./command-registry.ts";
import {
  asRecord,
  attachmentOption,
  canonicalDiscordGalleryAttachmentUrl,
  canonicalGalleryAttachmentSize,
  deferredEphemeralResponse,
  exactBoundedString,
  imageFilenameMatchesMime,
  interactionMessage,
  snowflake,
} from "./discord-interaction-helpers.ts";
import {
  DISCORD_APPLICATION_ID,
  DISCORD_GALLERY_CHANNEL_ID,
  DISCORD_GUILD_ID,
  DISCORD_MODERATOR_ROLE_IDS,
  DISCORD_PHOTO_DAY_CHANNEL_ID,
  DISCORD_REQUIRED_ROLE_IDS,
  DISCORD_VOTE_CHANNEL_ID,
  siteUrl,
  VERIFIED_ROLE_ID,
} from "./runtime-config.ts";
import {
  type DiscordInteractionReplayAdapter,
  type DiscordInteractionReplayClaim,
} from "./discord-interaction-replay.ts";
import { photoDayPollDraftFromModalSubmit } from "./photo-day-polls.ts";
import { voteToday } from "./reaper-vote-interactions.ts";

type Row = Record<string, unknown>;
type ReceiptCall = (
  action: "claim" | "complete" | "hold",
  id: string,
  lease: string | null,
) => Promise<unknown>;

// Bind only to the Website service RPC. An ambiguous reply never grants a lease.
export function receiptAdapter(
  call: ReceiptCall,
): DiscordInteractionReplayAdapter {
  return {
    bindingStatus: "durable-bound",
    async claim({ interactionId }): Promise<DiscordInteractionReplayClaim> {
      const row = asRecord(await call("claim", interactionId, null));
      if (
        row.status === "acquired" && typeof row.leaseToken === "string" &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
          .test(row.leaseToken)
      ) {
        return { status: "acquired", leaseToken: row.leaseToken };
      }
      if (
        row.status === "duplicate-complete" ||
        row.status === "duplicate-in-flight"
      ) return { status: row.status };
      return { status: "unavailable" };
    },
    async complete({ interactionId, leaseToken }) {
      return await call("complete", interactionId, leaseToken) === true;
    },
    async recordFailure({ interactionId, leaseToken }) {
      await call("hold", interactionId, leaseToken);
    },
  };
}

export type MemberReview = {
  userId: string;
  active: boolean;
  verified: boolean;
  gallery?: { waiting: number; approved: number };
};
type Job = {
  name: string;
  interactionId: string;
  userId: string;
  channelId: string;
  data: Row;
};
export type ReviewPorts = {
  publicKey: string;
  receipts: DiscordInteractionReplayAdapter;
  member: (id: string, signal: AbortSignal) => Promise<MemberReview | null>;
  // Existing workflows keep their own role, content, nonce and permission
  // checks. A dry-run worker cannot publish or mutate the reviewed guild.
  preview: (job: Job, signal: AbortSignal) => Promise<void>;
  edit: (
    interactionId: string,
    payload: { content: string; allowed_mentions: { parse: never[] } },
    signal: AbortSignal,
  ) => Promise<void>;
  retain: (task: Promise<unknown>) => void;
  privateProfilesReady?: boolean;
};
const manageRoles = 1n << 28n;
const eventRights = (1n << 33n) | (1n << 44n);
const closed = () =>
  interactionMessage(
    "This action is unavailable. Check your server access and try again later.",
  );
const isModerator = (roles: string[]) =>
  DISCORD_MODERATOR_ROLE_IDS.length > 0 &&
  DISCORD_MODERATOR_ROLE_IDS.every((id) =>
    !!snowflake(id) && roles.includes(id)
  );

function options(rule: GuildCommand, data: Row) {
  const entries = data.options === undefined ? [] : data.options;
  if (!Array.isArray(entries) || entries.length > rule.options.length) {
    return null;
  }
  const seen = new Map<string, unknown>();
  for (const option of entries) {
    const { name, type, value } = asRecord(option);
    const spec = rule.options.find((o) => o.name === name);
    if (!spec || type !== spec.type || seen.has(spec.name)) return null;
    if (
      type === 3 && (!exactBoundedString(value, spec.max_length ?? 20) ||
        (spec.choices && !spec.choices.includes(String(value))))
    ) return null;
    if (type === 5 && typeof value !== "boolean") return null;
    if (type === 11 && !snowflake(value)) return null;
    seen.set(spec.name, value);
  }
  return rule.options.some((o) => o.required && !seen.has(o.name))
    ? null
    : seen;
}

export function admit(payload: Row, member: MemberReview | null) {
  const requester = asRecord(payload.member), user = asRecord(requester.user);
  const userId = snowflake(user.id),
    interactionId = snowflake(payload.id),
    channelId = snowflake(payload.channel_id);
  const roles = requester.roles;
  if (
    !userId || !interactionId || !channelId ||
    !snowflake(DISCORD_APPLICATION_ID) || !snowflake(DISCORD_GUILD_ID) ||
    payload.guild_id !== DISCORD_GUILD_ID ||
    payload.application_id !== DISCORD_APPLICATION_ID ||
    !member || member.userId !== userId || member.active !== true ||
    typeof member.verified !== "boolean" ||
    (user.bot !== undefined && user.bot !== false) || !Array.isArray(roles) ||
    roles.length > 250 ||
    !roles.every((r) => snowflake(r)) || new Set(roles).size !== roles.length ||
    (requester.pending !== undefined && typeof requester.pending !== "boolean")
  ) return null;
  const verified = member.verified && !!snowflake(VERIFIED_ROLE_ID) &&
    roles.includes(VERIFIED_ROLE_ID) && !requester.pending;
  const data = asRecord(payload.data), command = payload.type === 2;
  let name = data.name;
  if (!command) {
    if (requester.pending || !snowflake(asRecord(payload.message).id)) {
      return null;
    }
    const id = data.custom_id;
    if (
      payload.type === 3 && data.component_type === 2 &&
      id === "vote_done:" + voteToday() && channelId === DISCORD_VOTE_CHANNEL_ID
    ) {
      name = "vote-status";
    } else if (
      channelId === DISCORD_PHOTO_DAY_CHANNEL_ID && isModerator(roles)
    ) {
      if (
        payload.type === 3 && data.component_type === 2 &&
        [
          "photo_day_poll:approve",
          "photo_day_poll:cancel",
          "photo_day_poll:edit",
        ].includes(String(id)) && typeof id === "string"
      ) {
        name = "photo-day-poll";
      } else if (payload.type === 5 && id === "photo_day_poll:edit_modal") {
        try {
          photoDayPollDraftFromModalSubmit(data);
        } catch {
          return null;
        }
        name = "photo-day-poll";
      } else return null;
    } else return null;
  } else if (data.type !== 1) return null;
  const rule = guildCommands.find((c) => c.name === name);
  if (
    !rule ||
    (requester.pending && !["help", "verify-status"].includes(rule.name)) ||
    (rule.access === "moderator" && !isModerator(roles)) ||
    (rule.access === "verified" && !verified)
  ) return null;
  const values = options(rule, data);
  if (!values) return null;
  if (name === "submit") {
    const image = attachmentOption(data, "image"), id = snowflake(image.id);
    if (
      channelId !== DISCORD_GALLERY_CHANNEL_ID ||
      !DISCORD_REQUIRED_ROLE_IDS.length ||
      !DISCORD_REQUIRED_ROLE_IDS.every((role) => roles.includes(role)) ||
      !id ||
      asRecord(asRecord(asRecord(data.resolved).attachments)[id]).id !== id ||
      values.get("image") !== id ||
      !canonicalDiscordGalleryAttachmentUrl(image.url, channelId, id) ||
      !imageFilenameMatchesMime(image.filename, image.content_type) ||
      !canonicalGalleryAttachmentSize(image.size)
    ) return null;
    // Reject, never silently truncate an older registration's 81–90 character title.
    if (String(values.get("title") ?? "").length > 80) return null;
  }
  if (name === "photo-day-poll" && command) {
    const count = [...values.keys()].filter((k) =>
      k.startsWith("option_")
    ).length;
    if (
      count === 1 ||
      Array.from({ length: count }, (_, i) => "option_" + (i + 1)).some((k) =>
        !values.has(k)
      )
    ) return null;
  }
  if (rule.name.startsWith("sync-")) {
    if (
      typeof requester.permissions !== "string" ||
      !/^(0|[1-9]\d{0,19})$/.test(requester.permissions)
    ) return null;
    const permissions = BigInt(requester.permissions),
      apply = values.get("mode") === "apply";
    if (
      permissions > 18446744073709551615n ||
      apply !== (values.get("confirm") === true)
    ) return null;
    const required = name === "sync-events" ? eventRights : manageRoles;
    if (
      (apply || name === "sync-ranks") && (permissions & required) !== required
    ) return null;
  }
  return {
    rule,
    verified,
    job: {
      interactionId,
      userId,
      channelId,
      data,
      name: command ? rule.name : String(data.custom_id),
    },
  };
}

function privateReply(
  name: string,
  verified: boolean,
  owner: MemberReview,
  profiles: boolean,
) {
  switch (name) {
    case "help":
      return "Mōchirīī · Start with /verify-status. Use /events for the schedule, /gallery-status for your submissions and /profile for your own settings. Guild participation is free.";
    case "verify-status":
      return verified
        ? "Your membership is verified. Use /events to find the next guild activity."
        : "Verification is incomplete. Accept the server rules and check your linked account at " +
          siteUrl("account");
    case "events":
      return "Guild events use Singapore time (UTC+8). Check dates and meeting details at " +
        siteUrl("events");
    case "gallery-status": {
      const counts = owner.gallery;
      if (
        !counts ||
        ![counts.waiting, counts.approved].every((n) =>
          Number.isSafeInteger(n) && n >= 0
        )
      ) return "Your gallery status is unavailable. Please try later.";
      return "Your submissions · " + counts.waiting + " awaiting review, " +
        counts.approved +
        " approved. Sharing outside the guild needs separate permission.";
    }
    case "profile":
      return profiles
        ? "Review your private profile and optional member sharing at " +
          siteUrl("account")
        : "Member profiles are unavailable. No profile has been shared by this command.";
    default:
      throw new Error("Unknown private command");
  }
}

async function limited<T>(
  task: Promise<T>,
  ms: number,
  onTimeout?: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout?.();
          reject(new Error("Deadline exceeded"));
        }, Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createReviewHandler(ports: ReviewPorts, ackMs = 2200) {
  let active = 0;
  return async (req: Request) => {
    if (new URL(req.url).pathname !== "/reaper-discord-interactions") {
      return new Response(null, { status: 404 });
    }
    if (
      active >= 16 || req.headers.has("content-encoding") || !ports.publicKey
    ) return closed();
    active++;
    const controller = new AbortController(), signal = controller.signal;
    const end = performance.now() + Math.min(2200, ackMs);
    const ack = Promise.withResolvers<Response>();
    let deferred = false;
    const handler = createReaperDiscordInteractionsHandler({
      runtimeReady: () => true,
      publicKey: () => ports.publicKey,
      replayAdapter: ports.receipts,
      async authorizedEffect(_, payload) {
        if (
          signal.aborted || performance.now() >= end ||
          payload.guild_id !== DISCORD_GUILD_ID ||
          payload.application_id !== DISCORD_APPLICATION_ID
        ) return closed();
        const id = snowflake(asRecord(asRecord(payload.member).user).id);
        if (!id) return closed();
        const member = await limited(
          ports.member(id, signal),
          end - performance.now(),
          () => controller.abort(),
        );
        const allowed = admit(payload, member);
        if (!allowed || !member || signal.aborted || performance.now() >= end) {
          return closed();
        }
        const { rule, verified, job } = allowed;
        if (rule.stage === "proposal") {
          return interactionMessage(
            privateReply(
              rule.name,
              verified,
              member,
              ports.privateProfilesReady === true,
            ),
          );
        }
        // Only an admitted, durably claimed operation may defer. Keep the
        // lease open until the work AND the private original edit settle.
        deferred = true;
        ack.resolve(deferredEphemeralResponse());
        await limited(
          ports.preview(job, signal),
          45000,
          () => controller.abort(),
        );
        await limited(
          ports.edit(job.interactionId, {
            content: "Private review complete. No guild changes were made.",
            allowed_mentions: { parse: [] },
          }, signal),
          5000,
          () => controller.abort(),
        );
        return deferredEphemeralResponse();
      },
    });
    const work = limited(handler(req), 55000, () => controller.abort()).catch(
      closed,
    ).finally(() => {
      active--;
    });
    try {
      ports.retain(work);
      const result = await limited(
        Promise.race([ack.promise, work]),
        end - performance.now(),
        () => controller.abort(),
      );
      return result.ok ? result : result.status === 503 ? closed() : result;
    } catch {
      if (!deferred) controller.abort();
      return deferred ? deferredEphemeralResponse() : closed();
    }
  };
}
