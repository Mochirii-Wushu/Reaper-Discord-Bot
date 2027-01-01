import { expect, test } from "bun:test";
import { checkedArtwork, verifiedRecipient, type SpotlightAdapter, type WinnerBinding } from "../src/spotlight-delivery.js";
import { SYNTHETIC_DISCORD_IDS as ID } from "./discord-fixtures.js";

const now = Date.parse("2027-01-14T00:00:00Z");
const profile = "10000000-0000-4000-8000-000000000001";
const winner = {
  guildId: ID.guild, winnerName: "Sample", monthKey: "2027-01-01",
  selectedProfileId: profile, verifiedProfileId: profile,
  discordId: ID.member, providerSubject: ID.member, verifiedAt: now,
  eligible: true, consent: true,
};
const read = (rows: WinnerBinding[], overrides: Partial<SpotlightAdapter> = {}) =>
  verifiedRecipient({
    binding: async () => rows,
    currentMember: async (id) => ({ guildId: ID.guild, id, bot: false, pending: false }),
    illustration: async () => { throw Error(); },
    ...overrides,
  }, ID.guild, winner.monthKey, "Sample", () => now);

test("only one consented current guild identity for the exact selection is eligible", async () => {
  expect(await read([winner])).toBe(ID.member);
  for (const change of [
    { guildId: ID.otherGuild }, { winnerName: "Other" }, { winnerName: "@everyone" },
    { monthKey: "2026-12-01" }, { eligible: false }, { consent: false },
    { verifiedProfileId: "other" }, { providerSubject: ID.message },
    { discordId: "0", providerSubject: "0" }, { verifiedAt: now + 1 }, { verifiedAt: now - 604800001 },
  ]) expect(await read([{ ...winner, ...change }])).toBeUndefined();
  expect(await read([])).toBeUndefined();
  expect(await read([winner, winner])).toBeUndefined();
  expect(await read([winner], { currentMember: async () => null })).toBeUndefined();
  expect(await read([winner], { binding: async () => { throw Error(); } })).toBeUndefined();
  for (const change of [{ pending: true }, { bot: true }, { id: ID.message }, { guildId: ID.otherGuild }]) {
    expect(await read([winner], {
      currentMember: async (id) => ({ guildId: ID.guild, id, bot: false, pending: false, ...change }),
    })).toBeUndefined();
  }
});

test("invalid media, including same-length substitutions, cannot be sent", () => {
  for (const size of [0, 8, 68816, 1048577]) expect(() => checkedArtwork(new Uint8Array(size))).toThrow();
});
