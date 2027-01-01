import nacl from "tweetnacl";
import {
  admit,
  createReviewHandler,
  receiptAdapter,
  type ReviewPorts,
} from "./review-interactions.ts";
import { guildCommands, registryReview } from "./command-registry.ts";
import { retryAfterMs } from "../reaper-discord-interactions/index.ts";
import { voteToday } from "./reaper-vote-interactions.ts";
import { readBoundedUtf8RequestBody } from "./bounded-request-body.ts";
import {
  DISCORD_APPLICATION_ID as app,
  DISCORD_GALLERY_CHANNEL_ID as gallery,
  DISCORD_GUILD_ID as guild,
  DISCORD_MODERATOR_ROLE_IDS as mods,
  DISCORD_PHOTO_DAY_CHANNEL_ID as photo,
  DISCORD_REQUIRED_ROLE_IDS as required,
  DISCORD_VOTE_CHANNEL_ID as vote,
  VERIFIED_ROLE_ID as verified,
} from "./runtime-config.ts";

function check(v: unknown, reason = "check failed"): asserts v {
  if (!v) throw new Error(reason);
}
const uid = "910000000000000001", other = "910000000000000002";
const owner = {
  userId: uid,
  active: true,
  verified: true,
  gallery: { waiting: 2, approved: 1 },
};
const base = {
  type: 2,
  id: "910000000000000004",
  guild_id: guild,
  application_id: app,
  channel_id: gallery,
  member: { user: { id: uid }, roles: required, permissions: "0" },
  data: { type: 1, name: "help" },
};
const pair = nacl.sign.keyPair();
const hex = (a: Uint8Array) =>
  Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
function signed(
  body: string,
  timestamp = String(Math.floor(Date.now() / 1000)),
  extra = "",
) {
  const signature = hex(
    nacl.sign.detached(
      new TextEncoder().encode(timestamp + body),
      pair.secretKey,
    ),
  );
  return new Request("https://review.test/reaper-discord-interactions", {
    method: "POST",
    headers: {
      "x-signature-timestamp": timestamp,
      "x-signature-ed25519": signature,
    },
    body: body + extra,
  });
}
function setup() {
  const log: string[] = [], tasks: Promise<unknown>[] = [];
  const ports: ReviewPorts = {
    publicKey: hex(pair.publicKey),
    receipts: receiptAdapter(async (action) => {
      log.push(action);
      return action === "claim"
        ? { status: "acquired", leaseToken: crypto.randomUUID() }
        : true;
    }),
    member: async () => owner,
    preview: async () => {
      log.push("preview");
    },
    edit: async (_, payload) => {
      check(!payload.allowed_mentions.parse.length);
      log.push("edit");
    },
    retain(task) {
      tasks.push(task);
    },
  };
  return { ports, log, tasks };
}

Deno.test("offline manifest accounts for eight observed, one held and five proposed commands", () => {
  const rows = guildCommands.filter((c) => c.stage === "observed").map((c) => ({
    name: c.name,
  }));
  const report = registryReview(rows);
  check(
    !report.writes && report.unverified.length === 8 &&
      report.proposals.length === 5 &&
      report.handlerOnly.join() === "photo-day-poll",
  );
  check(registryReview([{ name: "other" }]).unknown.length === 1);
  check(
    registryReview([{ name: "submit", type: 1, options: [] }]).changed
      .length === 1,
  );
  check(
    registryReview([{ name: "profile", type: 1 }]).unexpectedActivation
      .length === 1,
  );
  check(new Set(guildCommands.map((c) => c.name)).size === 14);
  let rejected = false;
  try {
    registryReview([...rows, rows[0]]);
  } catch {
    rejected = true;
  }
  check(rejected);
});
for (const cmd of guildCommands.filter((c) => c.stage === "proposal")) {
  for (
    const [role, roles, active, verifiedMember, enters] of [
      ["anonymous", [], false, false, false],
      ["guest", [], true, false, true],
      ["verified", [verified], true, true, true],
      ["member", required, true, true, true],
      ["moderator", mods, true, false, true],
      ["subscriber", [other], true, false, true],
      ["booster", [other], true, false, true],
      ["leader", [other], true, false, true],
      ["suspended", required, false, true, false],
      ["wrong guild", required, true, true, false],
    ] as const
  ) {
    Deno.test("private " + cmd.name + " · " + role, async () => {
      const { ports, log } = setup();
      ports.member = async () => ({
        ...owner,
        active,
        verified: verifiedMember,
      });
      const body = {
        ...base,
        guild_id: role === "wrong guild" ? other : guild,
        member: role === "anonymous" ? undefined : { ...base.member, roles },
        data: { type: 1, name: cmd.name },
      };
      const response = await createReviewHandler(ports)(
        signed(JSON.stringify(body)),
      );
      const message = await response.json();
      check(
        message.type === 4 && message.data.flags === 64 &&
          message.data.allowed_mentions.parse.length === 0,
      );
      const permitted = enters && (verifiedMember || cmd.access === "guild");
      const content = message.data.content;
      check(
        content.startsWith("This action") !== permitted,
        role + " " + cmd.name,
      );
      check(!content.includes(uid) && !log.includes("preview"));
      if (permitted && cmd.name === "gallery-status") {
        check(content.includes("2 awaiting"));
      }
      if (cmd.name === "profile") check(!content.includes("https:"));
    });
  }
}
Deno.test("application, guild, permission, role, typed options, and component boundaries", () => {
  const staff = { ...base, member: { ...base.member, roles: mods } };
  for (
    const name of ["sync-events", "sync-pending-verification", "sync-ranks"]
  ) {
    const bits = name === "sync-events"
      ? String((1n << 33n) | (1n << 44n))
      : String(1n << 28n);
    const data = {
      type: 1,
      name,
      options: [{ type: 3, name: "mode", value: "apply" }, {
        type: 5,
        name: "confirm",
        value: true,
      }],
    };
    const request = {
      ...staff,
      member: { ...staff.member, permissions: bits },
      data,
    };
    check(admit(request, owner));
    check(!admit({ ...base, data }, owner));
    check(!admit({ ...staff, data }, owner));
    for (const value of ["true", false, 1, null]) {
      check(
        !admit({
          ...request,
          data: {
            ...data,
            options: [data.options[0], { name: "confirm", type: 5, value }],
          },
        }, owner),
      );
    }
    check(
      !admit({
        ...request,
        data: { ...data, options: [...data.options, data.options[0]] },
      }, owner),
    );
  }
  for (
    const name of ["audit-modmail", "vote-reminder-preview", "photo-day-poll"]
  ) {
    const data = { name, type: 1 };
    check(admit({ ...staff, data }, owner));
    check(!admit({ ...base, data }, owner));
  }
  for (const name of ["vote-leaderboard", "vote-status"]) {
    check(admit({ ...base, data: { name, type: 1 } }, owner));
  }
  const button = {
    ...staff,
    type: 3,
    message: { id: other },
    channel_id: photo,
    data: { component_type: 2, custom_id: "photo_day_poll:approve" },
  };
  check(admit(button, owner));
  check(!admit({ ...button, member: base.member }, owner));
  check(!admit({ ...button, channel_id: other }, owner));
  check(!admit({ ...button, type: 5 }, owner));
  check(
    admit({
      ...button,
      channel_id: vote,
      data: { component_type: 2, custom_id: "vote_done:" + voteToday() },
    }, owner),
  );
  check(!admit({ ...base, application_id: other }, owner));
  check(!admit(base, { ...owner, userId: other }));
  check(
    !admit({
      ...base,
      member: { ...base.member, user: { id: uid, bot: true } },
    }, owner),
  );
  check(
    !admit({
      ...staff,
      member: { ...staff.member, pending: true },
      data: { name: "audit-modmail", type: 1 },
    }, owner),
  );
  check(
    !admit({
      ...base,
      data: {
        name: "submit",
        type: 1,
        options: [{ type: 11, name: "image", value: uid }],
      },
    }, owner),
  );
});
Deno.test("signed raw bytes, invalid requests, stale and future clocks, deadline and queue pressure", async () => {
  const { ports, log, tasks } = setup();
  const run = createReviewHandler(ports);
  const raw = JSON.stringify(base);
  for (
    const req of [
      signed(raw, undefined, " "),
      signed(raw, "1700000000"),
      signed(raw, "1999999999"),
      signed(raw, "1.8e9"),
    ]
  ) check((await run(req)).status === 401);
  check((await run(signed("x".repeat(65537)))).status === 413);
  await run(signed('{"type":1,"\\u0074ype":2}'));
  await run(signed("{"));
  check((await (await run(signed('{"type":1}'))).json()).type === 1);
  check(!log.length, "bad request reached receipt");
  const body = new Request("https://stall.test", {
    method: "POST",
    body: new ReadableStream<Uint8Array>(),
  });
  check(!(await readBoundedUtf8RequestBody(body, 20, 10)).ok);
  ports.member = () => new Promise(() => {});
  const slow = createReviewHandler(ports, 100);
  const start = performance.now();
  const reply = await (await slow(signed(raw))).json();
  check(reply.data.flags === 64 && performance.now() - start < 1000);
  await Promise.all(tasks);
  check(!log.includes("preview"));
  const gate = Promise.withResolvers<null>();
  ports.member = () => gate.promise;
  const batch = Array.from({ length: 22 }, () => run(signed(raw)));
  gate.resolve(null);
  await Promise.all(batch);
  check(log.filter((x) => x === "claim").length <= 17);
});
Deno.test("ack precedes completion and uncertainty is held without second edit", async () => {
  const body = JSON.stringify({
    ...base,
    data: { type: 1, name: "vote-status" },
  });
  const { ports, tasks, log } = setup();
  const gate = Promise.withResolvers<void>();
  ports.preview = () => gate.promise;
  ports.edit = async () => {
    log.push("edit");
    throw new Error("transport unavailable");
  };
  const reply = await (await createReviewHandler(ports)(signed(body))).json();
  check(reply.type === 5 && reply.data.flags === 64 && log.join() === "claim");
  gate.resolve();
  await Promise.all(tasks);
  check(log.join() === "claim,edit,hold");
  check(
    retryAfterMs(new Headers({ "Retry-After": "3" }), { retry_after: 1.25 }) ===
      3000,
  );
  check(retryAfterMs(new Headers(), { retry_after: 0.125 }) === 125);
  check(
    retryAfterMs(new Headers({ "Retry-After": "1" }), { retry_after: 4 }) ===
      4000,
  );
});
Deno.test("receipt store outage, unexpected lease, missing key, and opt-in account link", async () => {
  const { ports, log } = setup(),
    raw = JSON.stringify({ ...base, data: { type: 1, name: "profile" } });
  ports.privateProfilesReady = true;
  const reply = await (await createReviewHandler(ports)(signed(raw))).json();
  check(reply.data.content.includes("/account"));
  for (
    const call of [async () => {
      throw new Error("offline");
    }, async () => ({ status: "acquired", leaseToken: "wrong" })]
  ) {
    const result = await createReviewHandler({
      ...ports,
      receipts: receiptAdapter(call),
    })(signed(raw));
    check((await result.json()).data.content.startsWith("This action"));
  }
  check(!log.includes("preview"));
  check(
    (await (await createReviewHandler({ ...ports, publicKey: "" })(signed(raw)))
      .json()).data.flags === 64,
  );
});
Deno.test("review controls, poll editor, and member status reject malformed scopes", async () => {
  const editor = {
    ...base,
    type: 5,
    channel_id: photo,
    member: { ...base.member, roles: mods },
    message: { id: other },
    data: {
      custom_id: "photo_day_poll:edit_modal",
      components: [
        {
          type: 1,
          components: [{
            type: 4,
            custom_id: "photo_day_poll_question",
            value: "Which location?",
          }],
        },
        {
          type: 1,
          components: [{
            type: 4,
            custom_id: "photo_day_poll_options",
            value: "River\nGate",
          }],
        },
      ],
    },
  };
  check(admit(editor, owner), "valid photo editor");
  check(!admit({ ...editor, member: base.member }, owner));
  check(!admit({ ...editor, data: { ...editor.data, components: [] } }, owner));
  const { ports, log } = setup();
  ports.member = async () => ({ ...owner, userId: other });
  const denied = await (await createReviewHandler(ports)(
    signed(
      JSON.stringify({ ...base, data: { type: 1, name: "gallery-status" } }),
    ),
  )).json();
  check(
    denied.data.content.startsWith("This action") && !log.includes("preview"),
  );
});

Deno.test("submit accepts only a verified active member, one bound image and exact optional metadata", () => {
  const image = { name: "image", type: 11, value: other };
  const attachment = {
    id: other,
    filename: "flower.png",
    content_type: "image/png",
    size: 8 * 1024 * 1024,
    url: "https://cdn.discordapp.com/attachments/" + gallery + "/" + other +
      "/flower.png",
  };
  const submit = {
    ...base,
    data: {
      name: "submit",
      type: 1,
      options: [image],
      resolved: { attachments: { [other]: attachment } },
    },
  };
  const title = { name: "title", type: 3, value: "A".repeat(80) };
  const caption = { name: "subtitle", type: 3, value: "B".repeat(300) };
  const share = { name: "share_to_instagram", type: 5, value: true };
  check(admit(submit, owner));
  check(
    admit({
      ...submit,
      data: { ...submit.data, options: [image, title, caption, share] },
    }, owner),
  );
  for (
    const options of [
      [image, share, share],
      [image, { ...share, value: "yes" }],
      [image, { ...title, value: title.value + "A" }],
      [image, { ...caption, value: caption.value + "B" }],
    ]
  ) {
    check(!admit({ ...submit, data: { ...submit.data, options } }, owner));
  }
  for (const omitted of required) {
    check(
      !admit({
        ...submit,
        member: {
          ...base.member,
          roles: required.filter((role) => role !== omitted),
        },
      }, owner),
    );
  }
  for (
    const invalid of [{ id: uid }, { size: attachment.size + 1 }, {
      filename: "flower.jpg",
    }]
  ) {
    const resolved = {
      attachments: { [other]: { ...attachment, ...invalid } },
    };
    check(!admit({ ...submit, data: { ...submit.data, resolved } }, owner));
  }
  check(!admit(submit, { ...owner, verified: false }));
  check(!admit(submit, { ...owner, active: false }));
});
