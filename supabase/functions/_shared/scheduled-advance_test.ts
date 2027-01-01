import { type AdvanceAdapter, advancePath } from "./scheduled-advance.ts";
import { createReaperDiscordInteractionsHandler } from "../reaper-discord-interactions/index.ts";

const guild = "900000000000000004";
const id = "12345678-1234-4123-8123-123456789abc";
const url = "https://service.example" + advancePath;
const header = "x-mochirii-event-advance-capability";
const cap = "a".repeat(64);
const json = '{"dispatchId":"' + id + '"}';
const valid = {
  guildId: guild,
  interactionId: "90000000000000000001",
  activityKeys: ["breaking-army", "showdown"],
};
function request(
  body = json,
  headers: Record<string, string> = {},
  suffix = "",
) {
  return new Request(url + suffix, {
    method: "POST",
    headers: { "content-type": "application/json", [header]: cap, ...headers },
    body,
  });
}
function check(value: unknown) {
  if (!value) throw new Error("advance contract");
}
function fixture() {
  const tasks: Promise<void>[] = [];
  const calls: string[] = [];
  let lease = "";
  const owner: AdvanceAdapter = {
    projectUrl: "https://db.example",
    expectedProjectUrl: "https://db.example",
    guildId: guild,
    expectedGuildId: guild,
    botConfigured: true,
    async rpc(name, args, signal) {
      check(
        !signal.aborted && args.p_dispatch_id === id &&
          args.p_owner_id.length === 36,
      );
      if (name === "reaper_claim_event_advance") {
        calls.push("claim");
        if (lease || args.p_capability !== cap) {
          return { data: null, error: null };
        }
        lease = args.p_owner_id;
        return { data: valid, error: null };
      }
      check(Object.keys(args).length === 2 && args.p_owner_id === lease);
      calls.push("finish");
      return { data: true, error: null };
    },
    async runReserved(job, signal) {
      check(
        !signal.aborted && job.reservationOwnerId === lease &&
          job.interactionId === valid.interactionId &&
          job.advanceKeys.join() === valid.activityKeys.join(),
      );
      calls.push("run");
    },
    retain(promise) {
      tasks.push(promise);
    },
    hold(dispatch) {
      check(dispatch === id);
      calls.push("hold");
    },
  };
  const handler = () =>
    createReaperDiscordInteractionsHandler({
      scheduledWriter: owner,
      runtimeReady: () => {
        throw Error("wrong writer");
      },
    });
  return { tasks, owner, calls, handler };
}
Deno.test("advance isolated from signed interactions, absent unless explicitly bound", async () => {
  const handler = createReaperDiscordInteractionsHandler();
  check((await handler(request())).status === 503);
  const f = fixture(), run = f.handler();
  for (
    const r of [
      new Request(url),
      request(json, {}, "?x=1"),
      request(json, {}, "/other"),
    ]
  ) check((await run(r)).status === 404);
  for (
    const h of Array.of<Record<string, string>>({ [header]: "" }, {
      [header]: cap.toUpperCase(),
    }, {
      "content-type": "text/plain",
    }, { "content-encoding": "gzip" })
  ) check((await run(request(json, h))).status === 401);
  for (
    const value of [
      "{",
      json.replace("4123", "3123"),
      json.replace("}", " ," + json.slice(1)),
      json.replace("}", ', "x":1}'),
      json + " ".repeat(130),
    ]
  ) check((await run(request(value))).status === 400);
  check((await run(request(json, { "content-length": "1" }))).status === 400);
  for (
    const override of [{ projectUrl: "https://wrong.example" }, {
      guildId: "900000000000000009",
    }, { botConfigured: false }]
  ) {
    const call = createReaperDiscordInteractionsHandler({
      scheduledWriter: { ...f.owner, ...override },
    });
    check((await call(request())).status === 503);
  }
  check(!f.calls.length);
});
Deno.test("advance competes for one Website reservation and cannot be replayed after replacement", async () => {
  const f = fixture();
  check(
    (await f.handler()(request(json, { [header]: "f".repeat(64) }))).status ===
      401,
  );
  const status =
    (await Promise.all(Array.from({ length: 8 }, () => f.handler()(request()))))
      .map((r) => r.status);
  await Promise.all(f.tasks);
  check(
    status.filter((x) => x === 202).length === 1 &&
      status.filter((x) => x === 401).length === 7,
  );
  check((await f.handler()(request())).status === 401);
  check(
    f.tasks.length === 1 &&
      f.calls.filter((c) => c !== "claim").join() === "run,finish",
  );
});
Deno.test("invalid claim cannot advance a second guild, manual series, duplicate keys or interaction namespace", async () => {
  for (
    const row of [
      { ...valid, guildId: "900000000000000007" },
      { ...valid, interactionId: "80000000000000000001" },
      { ...valid, activityKeys: [] },
      { ...valid, activityKeys: ["showdown", "showdown"] },
      { ...valid, activityKeys: ["another"] },
    ]
  ) {
    const f = fixture();
    f.owner.rpc = async () => ({ data: row, error: null });
    check(
      (await f.handler()(request())).status === 401 &&
        f.calls.join() === "hold" && !f.tasks.length,
    );
  }
});
Deno.test("lost claim, rejected retention, uncertain work and stale completion stay fenced", async () => {
  for (const failure of ["claim", "retain", "run", "finish"]) {
    const f = fixture();
    const original = f.owner.rpc;
    f.owner.rpc = async (name, args, signal) => {
      const result = await original(name, args, signal);
      if (name.includes(failure) && result.data) throw Error("lost reply");
      return result;
    };
    if (failure === "retain") {
      f.owner.retain = () => {
        throw Error("no worker");
      };
    }
    if (failure === "run") {
      f.owner.runReserved = async () => {
        throw Error("lost write");
      };
    }
    check(
      (await f.handler()(request())).status ===
        (["claim", "retain"].includes(failure) ? 503 : 202),
    );
    await Promise.all(f.tasks);
    check((await f.handler()(request())).status === 401);
    check(f.calls.filter((x) => x === "hold").length === 1);
    check(
      f.calls.filter((x) => x === "run").length ===
        (failure === "finish" ? 1 : 0),
    );
  }
});
