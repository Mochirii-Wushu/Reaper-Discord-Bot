import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const contract = JSON.parse(readFileSync(new URL("docs/operations/gateway-artifact.v1.json", root), "utf8")).build;
const releaseKey = fileURLToPath(new URL("security/redhat-release-key.txt", root));
const rekorKey = fileURLToPath(new URL("security/redhat-rekor-key.pem", root));
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex");
if (sha(releaseKey) !== contract.redHatReleaseKeySha256 || sha(rekorKey) !== contract.redHatRekorKeySha256) throw new Error("Red Hat trust key bytes drifted.");
const localContainer = process.argv.length === 3 && process.argv[2] === "--container";
if (process.argv.length !== 2 && !localContainer) throw new Error("Unexpected runtime verification argument.");
function run(args, env = {}) {
  const options = { env: {...process.env, ...env}, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 };
  if (!localContainer) return execFileSync("cosign", args, options);
  // Local reproducibility only; hosted workflows use their pinned Cosign action.
  const mount = [`type=bind,src=${releaseKey},dst=/release-key.txt,readonly`, `type=bind,src=${rekorKey},dst=/rekor-key.pem,readonly`];
  const flags = ["run", "--rm", "--pull", "never", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:rw,nosuid,noexec,size=32m", "-e", "HOME=/tmp", "--mount", mount[0], "--mount", mount[1]];
  if (env.SIGSTORE_REKOR_PUBLIC_KEY) flags.push("-e", "SIGSTORE_REKOR_PUBLIC_KEY=/rekor-key.pem");
  return execFileSync("docker", [...flags, "ghcr.io/sigstore/cosign/cosign@sha256:cdb23f652a55fef7b4b3c0f02fe0742e5a7017709c76c574e05be9febcf5d86e", ...args.map(a => a === releaseKey ? "/release-key.txt" : a)], {...options, env:process.env});
}
const redHatEnv = { SIGSTORE_REKOR_PUBLIC_KEY: rekorKey };
const digest = image => image.split("@sha256:").at(-1);
const assert = (result, description) => { if (!result) throw new Error(description); };
function checkRelease(image) {
  const claims = JSON.parse(run(["verify", "--new-bundle-format=false", "--key", releaseKey, image], redHatEnv));
  assert(Array.isArray(claims) && claims.length > 0 && claims.every(c => c.critical?.image?.["docker-manifest-digest"] === "sha256:" + digest(image) && c.optional?.Bundle?.SignedEntryTimestamp), "Red Hat release signature or private Rekor timestamp was not bound to the exact digest.");
}
const distroless = JSON.parse(run(["verify", "--certificate-oidc-issuer", "https://accounts.google.com", "--certificate-identity", "keyless@distroless.iam.gserviceaccount.com", contract.runtimeImage]));
assert(distroless.length > 0 && distroless.every(c => c.critical?.image?.["docker-manifest-digest"] === "sha256:" + digest(contract.runtimeImage)), "Distroless Node source signature drifted.");
for (const image of [contract.runtimeLibraryIndex, contract.runtimeLibrarySource, contract.libraryExtractor]) checkRelease(image);
// The vendor's SBOM referrer has no Rekor entry. Its signed subject/package list
// is verified separately, never as a substitute for the strict release check.
const envelopes = run(["verify-attestation", "--key", releaseKey, "--insecure-ignore-tlog", "--type", "spdxjson", contract.runtimeLibrarySource]).trim().split(/\r?\n/).map(JSON.parse);
assert(envelopes.length > 0, "Signed vendor SBOM missing.");
for (const envelope of envelopes) {
  const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
  assert(statement.predicateType === "https://spdx.dev/Document" && statement.subject?.some(s => s.digest?.sha256 === digest(contract.runtimeLibrarySource)), "Vendor SBOM subject does not match.");
  for (const [name, entry] of Object.entries(contract.runtimeLibraries)) {
    const packages = statement.predicate?.packages?.filter(p => p.name === name);
    assert(packages?.length > 0 && packages.every(p => p.versionInfo === entry.version), `Signed vendor SBOM does not bind ${name}.`);
  }
}
console.log("Exact runtime inputs, strict Red Hat release transparency, and signed vendor SBOM verified.");
