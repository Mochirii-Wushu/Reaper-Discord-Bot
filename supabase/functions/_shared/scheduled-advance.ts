// Website owns both the reservation and the scheduled event writer. A host
// may supply its verified service adapter only after an approved cutover.
import { readBoundedUtf8RequestBody } from "./bounded-request-body.ts";
import { parseJsonObjectNoDuplicateKeys } from "./strict-json.ts";

export const advancePath = "/reaper-discord-interactions/advance";
const pattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Activity = "breaking-army" | "showdown";
type Job = {
  interactionId: string;
  reservationOwnerId: string;
  advanceKeys: Activity[];
};

export interface AdvanceAdapter {
  projectUrl: string;
  expectedProjectUrl: string;
  guildId: string;
  expectedGuildId: string;
  botConfigured: boolean;
  // Bind only the Website service client's two RPCs. Never fall back to
  // manual event sync, which would allocate its own, competing reservation.
  rpc(
    name: "reaper_claim_event_advance" | "reaper_finish_event_advance",
    args: Record<string, string>,
    signal: AbortSignal,
  ): Promise<{ data: unknown; error: unknown }>;
  runReserved(job: Job, signal: AbortSignal): Promise<void>;
  retain(task: Promise<void>): void;
  hold(id: string): void;
}

function response(status: number) {
  return new Response(status === 202 ? "Accepted." : null, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function validJob(
  value: unknown,
  guild: string,
): value is Omit<Job, "reservationOwnerId" | "advanceKeys"> & {
  activityKeys: Activity[];
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { guildId, interactionId, activityKeys: keys } = value as Record<
    string,
    unknown
  >;
  return guildId === guild && typeof interactionId === "string" &&
    /^9\d{19}$/.test(interactionId) && Array.isArray(keys) &&
    keys.length >= 1 && keys.length <= 2 &&
    new Set(keys).size === keys.length &&
    keys.every((k) => k === "breaking-army" || k === "showdown");
}

async function bounded<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Deadline exceeded"));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function scheduledAdvance(
  req: Request,
  owner?: AdvanceAdapter,
): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname !== advancePath || url.search || req.method !== "POST") {
    return response(404);
  }
  if (
    !owner || !owner.botConfigured ||
    !/^https:\/\/[a-z0-9.-]+$/.test(owner.expectedProjectUrl) ||
    owner.projectUrl !== owner.expectedProjectUrl ||
    !/^[1-9]\d{16,19}$/.test(owner.expectedGuildId) ||
    owner.expectedGuildId !== owner.guildId
  ) return response(503);

  const capability = req.headers.get("x-mochirii-event-advance-capability") ??
    "";
  if (
    !/^[a-f0-9]{64}$/.test(capability) ||
    req.headers.get("content-type") !== "application/json" ||
    req.headers.has("content-encoding")
  ) return response(401);

  let id: string;
  try {
    const body = await readBoundedUtf8RequestBody(req, 128, 1200);
    if (!body.ok) return response(400);
    const payload = parseJsonObjectNoDuplicateKeys(body.text, {
      maximumBytes: 128,
      maximumDepth: 2,
    });
    if (
      Object.keys(payload).length !== 1 ||
      typeof payload.dispatchId !== "string" ||
      !pattern.test(payload.dispatchId)
    ) return response(400);
    id = payload.dispatchId;
  } catch {
    return response(400);
  }

  const token = crypto.randomUUID();
  const args = { p_dispatch_id: id, p_owner_id: token };
  try {
    const { data, error } = await bounded(
      1200,
      (signal) =>
        owner.rpc("reaper_claim_event_advance", {
          ...args,
          p_capability: capability,
        }, signal),
    );
    if (error) throw new Error("Claim unavailable");
    if (!validJob(data, owner.guildId)) {
      if (data != null) owner.hold(id);
      return response(401);
    }
    // Finish checks the authoritative, completed run, never the HTTP status.
    // On uncertainty do not retry, release the fence, or invoke a second writer.
    let start!: () => void;
    const admitted = new Promise<void>((resolve) => {
      start = resolve;
    });
    const task = admitted.then(async () => {
      await bounded(45000, (signal) =>
        owner.runReserved({
          interactionId: data.interactionId,
          reservationOwnerId: token,
          advanceKeys: [...data.activityKeys],
        }, signal));
      const finished = await bounded(
        2000,
        (signal) => owner.rpc("reaper_finish_event_advance", args, signal),
      );
      if (finished.error || finished.data !== true) {
        throw new Error("Run unconfirmed");
      }
    }).catch(() => owner.hold(id));
    owner.retain(task);
    start();
    return response(202);
  } catch {
    owner.hold(id);
    return response(503);
  }
}
