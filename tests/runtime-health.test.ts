import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRuntimeHealthReporter,
  RuntimeHealthReporter,
  validateGatewayHealthDocument,
} from "../src/runtime-health.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("RuntimeHealthReporter", () => {
  test("writes a bounded provider-neutral readiness snapshot atomically", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mochirii-health-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "gateway.json");
    const reporter = new RuntimeHealthReporter({
      path,
      clock: () => new Date("2026-07-30T00:00:00.000Z"),
    });

    await reporter.publish("starting");
    await reporter.publish("ready");
    await reporter.resumed();

    expect(
      validateGatewayHealthDocument(JSON.parse(readFileSync(path, "utf8"))),
    ).toEqual({
      schemaVersion: 1,
      status: "ready",
      observedAt: "2026-07-30T00:00:00.000Z",
      sequence: 3,
      resumeCount: 1,
    });
    expect(readFileSync(path, "utf8")).not.toContain("token");
  });

  test("stays inert when no host path is configured", async () => {
    const reporter = createRuntimeHealthReporter({});
    expect(reporter.enabled).toBe(false);
    await expect(reporter.publish("ready")).resolves.toBeUndefined();
  });

  test("rejects relative state paths and unsafe heartbeat intervals", () => {
    expect(() => createRuntimeHealthReporter({
      REAPER_HEALTH_STATE_PATH: "gateway.json",
    })).toThrow("absolute path");
    expect(() => createRuntimeHealthReporter({
      REAPER_HEALTH_HEARTBEAT_MS: "1000",
    })).toThrow("15000 through 300000");
  });

  test("rejects malformed readiness documents", () => {
    expect(() => validateGatewayHealthDocument({ status: "ready" })).toThrow(
      "malformed",
    );
    const ready = { schemaVersion: 1, status: "ready", observedAt: "2027-01-01T00:00:00.000Z", sequence: 1, resumeCount: 0 };
    for (const patch of [
      { extra: true }, { observedAt: "2027-01-01" }, { observedAt: "2027-02-30T00:00:00.000Z" },
      { sequence: Number.MAX_SAFE_INTEGER + 1 }, { resumeCount: Number.MAX_SAFE_INTEGER + 1 },
    ]) expect(() => validateGatewayHealthDocument({ ...ready, ...patch })).toThrow();
  });

  test("observes connectivity at each heartbeat without refreshing a stale ready state", async () => {
    let connected = true;
    let now = 1000;
    const observed: string[] = [];
    const reporter = new RuntimeHealthReporter({
      path: join(tmpdir(), "synthetic-health.json"), clock: () => new Date(now),
      isConnected: () => connected, writer: async (_, body) => {
        const entry = validateGatewayHealthDocument(JSON.parse(body));
        observed.push([entry.status, Date.parse(entry.observedAt), entry.resumeCount].join("/"));
      },
    });
    const first = reporter.publish("ready");
    now += 1000;
    connected = false;
    const lost = reporter.heartbeat();
    now += 1000;
    connected = true;
    await Promise.all([first, lost, reporter.resumed()]);
    await reporter.publish("error");
    await reporter.heartbeat();
    expect(observed).toEqual(["ready/1000/0", "disconnected/2000/0", "ready/3000/1", "error/3000/1", "error/3000/1"]);
  });
});
