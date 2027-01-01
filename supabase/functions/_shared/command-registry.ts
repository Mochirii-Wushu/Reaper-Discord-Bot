// Offline review and dispatch policy only. Never serialize this as a bulk update.
export type OptionRule = {
  name: string;
  type: 3 | 5 | 11;
  required?: boolean;
  max_length?: number;
  choices?: readonly string[];
};
export type GuildCommand = {
  name: string;
  access: "guild" | "verified" | "moderator";
  stage: "observed" | "handler-only" | "proposal";
  options: readonly OptionRule[];
  defaultPermission?: string;
};
function syncOptions(required: boolean): OptionRule[] {
  return [
    { name: "mode", type: 3, required, choices: ["preview", "apply"] },
    { name: "confirm", type: 5 },
  ];
}
export const guildCommands: readonly GuildCommand[] = [
  {
    name: "audit-modmail",
    access: "moderator",
    stage: "observed",
    options: [],
  },
  {
    name: "submit",
    access: "verified",
    stage: "observed",
    options: [
      { name: "image", type: 11, required: true },
      { name: "title", type: 3, max_length: 90 },
      { name: "subtitle", type: 3, max_length: 220 },
      { name: "share_to_instagram", type: 5 },
    ],
  },
  {
    name: "sync-events",
    access: "moderator",
    stage: "observed",
    options: syncOptions(false),
  },
  {
    name: "sync-pending-verification",
    access: "moderator",
    stage: "observed",
    options: syncOptions(true),
    defaultPermission: "268435456",
  },
  {
    name: "sync-ranks",
    access: "moderator",
    stage: "observed",
    options: syncOptions(false),
    defaultPermission: "268435456",
  },
  { name: "vote-leaderboard", access: "guild", stage: "observed", options: [] },
  {
    name: "vote-reminder-preview",
    access: "moderator",
    stage: "observed",
    options: [],
  },
  { name: "vote-status", access: "guild", stage: "observed", options: [] },
  {
    name: "photo-day-poll",
    access: "moderator",
    stage: "handler-only",
    options: [
      { name: "question", type: 3, max_length: 220 },
      ...[1, 2, 3, 4, 5].map((n) => ({
        name: "option_" + n,
        type: 3 as const,
        max_length: 90,
      })),
    ],
  },
  { name: "help", access: "guild", stage: "proposal", options: [] },
  { name: "verify-status", access: "guild", stage: "proposal", options: [] },
  { name: "events", access: "guild", stage: "proposal", options: [] },
  {
    name: "gallery-status",
    access: "verified",
    stage: "proposal",
    options: [],
  },
  { name: "profile", access: "verified", stage: "proposal", options: [] },
];

export function registryReview(rows: unknown) {
  if (!Array.isArray(rows) || rows.length > 100) {
    throw new Error("Expected a bounded guild command list.");
  }
  const names = new Set<string>();
  const unknown: string[] = [],
    changed: string[] = [],
    unverified: string[] = [];
  for (const row of rows) {
    const name = row?.name;
    if (
      typeof name !== "string" || !/^[a-z0-9_-]{1,32}$/.test(name) ||
      names.has(name)
    ) throw new Error("Invalid or repeated command name.");
    names.add(name);
    const rule = guildCommands.find((c) => c.name === name);
    if (!rule) {
      unknown.push(name);
      continue;
    }
    if (row.type === undefined) {
      unverified.push(name);
      continue;
    }
    const options = row.options ?? [];
    if (
      row.type !== 1 || !Array.isArray(options) ||
      options.length !== rule.options.length ||
      (row.default_member_permissions ?? null) !==
        (rule.defaultPermission ?? null) ||
      options.some((o: Record<string, unknown>, i: number) => {
        const expected = rule.options[i];
        return !o || o.name !== expected.name || o.type !== expected.type ||
          (o.required ?? false) !== (expected.required ?? false) ||
          o.max_length !== expected.max_length ||
          o.autocomplete === true || o.min_length !== undefined ||
          !Array.isArray(o.choices ?? []) ||
          JSON.stringify(
              ((o.choices ?? []) as { value: unknown }[]).map((x) => x.value),
            ) !== JSON.stringify(expected.choices ?? []);
      })
    ) changed.push(name);
  }
  const missing = (stage: GuildCommand["stage"]) =>
    guildCommands.filter((c) => c.stage === stage && !names.has(c.name)).map(
      (c) => c.name,
    );
  return {
    writes: false,
    observed: rows.length,
    unknown,
    changed,
    unverified,
    missing: missing("observed"),
    handlerOnly: missing("handler-only"),
    proposals: missing("proposal"),
    unexpectedActivation: guildCommands.filter((c) =>
      c.stage !== "observed" && names.has(c.name)
    ).map((c) => c.name),
  };
}
