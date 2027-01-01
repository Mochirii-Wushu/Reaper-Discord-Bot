import { createHash } from "node:crypto";
import { canonicalDiscordIdentifier } from "./gallery-ingest-auth.js";

// Trusted, private service output for the existing selection. Never accept these
// fields from the public winner DTO or resolve a recipient by display name.
export type WinnerBinding = {
  guildId: string;
  monthKey: string;
  winnerName: string;
  selectedProfileId: string;
  verifiedProfileId: string;
  discordId: string;
  providerSubject: string;
  verifiedAt: number;
  eligible: boolean;
  consent: boolean;
};

export type SpotlightAdapter = {
  binding: (month: string, signal: AbortSignal) => Promise<readonly WinnerBinding[]>;
  currentMember: (id: string, signal: AbortSignal) =>
    Promise<{ guildId: string; id: string; bot: boolean; pending: boolean } | null>;
  illustration: (signal: AbortSignal) => Promise<Uint8Array>;
};

export type SpotlightAttachment = { image: Uint8Array; recipient?: string };

export function checkedArtwork(input: Uint8Array) {
  if (input.byteLength !== 68816) throw new Error("Unexpected spotlight image size.");
  const image = new Uint8Array(input);
  if (createHash("sha256").update(image).digest("hex") !==
    "0709b9af29722ccb448f26f23da1f576a58604001fbf6733f7522cc5ca7297a5") {
    throw new Error("Unapproved spotlight image.");
  }
  return image;
}

async function bounded<T>(task: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.timeout(2500);
  return Promise.race([task(signal), new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Spotlight check timed out.")), { once: true });
  })]);
}

export async function verifiedRecipient(
  adapter: SpotlightAdapter, guildId: string, month: string, name: string, clock: () => number,
): Promise<string | undefined> {
  if (/[<>@]/u.test(name)) return;
  try {
    const rows = await bounded((signal) => adapter.binding(month, signal));
    const row = rows[0];
    if (!Array.isArray(rows) || rows.length !== 1 || !row || !canonicalDiscordIdentifier(guildId) ||
      row.guildId !== guildId || row.monthKey !== month || row.winnerName !== name ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(row.selectedProfileId) ||
      row.selectedProfileId !== row.verifiedProfileId || row.consent !== true || row.eligible !== true ||
      !canonicalDiscordIdentifier(row.discordId) || row.discordId !== row.providerSubject) return;
    const member = await bounded((signal) => adapter.currentMember(row.discordId, signal));
    const age = clock() - row.verifiedAt;
    if (member?.guildId === guildId && member.id === row.discordId && member.bot === false && member.pending === false &&
      Number.isSafeInteger(row.verifiedAt) && age >= 0 && age <= 168 * 3600_000) return row.discordId;
  } catch {
    // Absence or ambiguity may never broaden the mention list.
  }
}

export async function spotlightAttachment(
  adapter: SpotlightAdapter, guildId: string, month: string, name: string, clock: () => number,
): Promise<SpotlightAttachment> {
  const image = checkedArtwork(await bounded((signal) => adapter.illustration(signal)));
  return { image, recipient: await verifiedRecipient(adapter, guildId, month, name, clock) };
}
