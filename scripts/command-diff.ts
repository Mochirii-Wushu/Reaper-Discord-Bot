import { readFileSync, statSync } from "node:fs";
import { registryReview } from "../supabase/functions/_shared/command-registry.ts";
import { parseJsonNoDuplicateKeys } from "../supabase/functions/_shared/strict-json.ts";

// Jan 1 audit, names only. This is deliberately independent of the candidate.
const snapshot = ["audit-modmail", "submit", "sync-events", "sync-pending-verification",
  "sync-ranks", "vote-leaderboard", "vote-reminder-preview", "vote-status"];
const [file, ...extra] = process.argv.slice(2);
if (extra.length || file?.startsWith("-") || (file && (!file.endsWith(".json") ||
    !statSync(file).isFile() || statSync(file).size > 65536))) {
  throw new Error("Use one local sanitized JSON snapshot of at most 64 KiB.");
}
const result = registryReview(file ? parseJsonNoDuplicateKeys(readFileSync(file, "utf8"))
  : snapshot.map(name => ({ name })));
console.log(JSON.stringify(result, null, 2));
if (file && [result.unknown,result.changed,result.unverified,result.missing,result.unexpectedActivation].some(a=>a.length)) process.exitCode = 1;
