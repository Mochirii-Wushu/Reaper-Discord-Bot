import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { build } = JSON.parse(readFileSync(new URL("../docs/operations/gateway-artifact.v1.json", import.meta.url), "utf8"));
const image = process.env.REAPER_CONTAINER_IMAGE || "mochirii-reaper-gateway:local";
const expectedRevision = process.env.REAPER_EXPECTED_REVISION || process.env.EXPECTED_SHA || "";

function docker(args) {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const [inspection] = JSON.parse(docker(["image", "inspect", image]));
const errors = [];
const config = inspection?.Config ?? {};
if (inspection.Os !== "linux" || inspection.Architecture !== "amd64") errors.push("Unexpected Gateway platform.");
const libraryCheck = `
  const fs = require("node:fs");
  const digest = require("node:crypto").createHash("sha256").update(fs.readFileSync(process.execPath)).digest("hex");
  const header = process.report.getReport().header;
  if (digest !== ${JSON.stringify(build.runtimeNodeSha256)} || header.glibcVersionRuntime !== ${JSON.stringify(build.runtimeGlibcVersion)}) process.exit(2);
  if (!fs.readFileSync('/etc/os-release', 'utf8').includes('ID="' + ${JSON.stringify(build.runtimeDistro)} + '"')) process.exit(2);
  if (["/bin/sh", "/usr/bin/sh", "/usr/bin/bash", "/usr/bin/rpm", "/usr/bin/dpkg", "/usr/bin/apt", "/usr/bin/npm", "/usr/bin/dnf", "/usr/bin/sqlite3"].some(file => fs.existsSync(file))) process.exit(2);
  for (const pkg of Object.values(${JSON.stringify(build.runtimeLibraries)})) for (const [name, expected] of Object.entries(pkg.files)) {
    const bin = fs.readFileSync('/lib64/' + name);
    if (require("node:crypto").createHash("sha256").update(bin).digest("hex") !== expected) process.exit(2);
  }
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync('/usr/lib/sysimage/rpm/rpmdb.sqlite',{readOnly:true});
  const names=db.prepare('SELECT DISTINCT key FROM Name ORDER BY key').all().map(row=>String(row.key));
  if (JSON.stringify(names)!==JSON.stringify(['glibc','libgcc','libstdc++'])) process.exit(2);
  db.close();
  for (const [file, expected] of Object.entries(${JSON.stringify(build.runtimeLicenseHashes)})) if(require("node:crypto").createHash("sha256").update(fs.readFileSync('/usr/share/licenses/'+file)).digest('hex') !== expected) process.exit(2);
  if (process.versions.modules !== '127' || process.versions.napi !== '10' || process.arch !== 'x64') process.exit(2);

`;
docker(["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt",
  "no-new-privileges", "--entrypoint", "/nodejs/bin/node", image, "-e", libraryCheck]);

if (config.User !== "65532:65532") errors.push("Container runtime user must be numeric nonroot.");
if (JSON.stringify(config.Entrypoint) !== JSON.stringify(["/nodejs/bin/node", "dist/index.js"])) {
  errors.push("Container entrypoint drifted from the Gateway worker.");
}
if (JSON.stringify(config.Healthcheck?.Test) !== JSON.stringify(["CMD", "/nodejs/bin/node", "dist/healthcheck.js"])) {
  errors.push("Container readiness command drifted.");
}
if (config.ExposedPorts && Object.keys(config.ExposedPorts).length) errors.push("Gateway image must not expose a port.");
if ((config.Env ?? []).some((entry) => /^(?:DISCORD|SUPABASE|.*TOKEN|.*SECRET|.*PASSWORD|.*PRIVATE_KEY)=/i.test(entry))) {
  errors.push("Container image must not contain provider credentials.");
}

const metadata = config.Labels ?? {};
for (const key of ["org.opencontainers.image.created", "org.opencontainers.image.revision", "org.opencontainers.image.source", "org.opencontainers.image.title", "org.opencontainers.image.version"]) {
  if (!metadata[key]) errors.push(`Container is missing ${key}.`);
}
if (!/^[0-9a-f]{40}$/.test(metadata["org.opencontainers.image.revision"] ?? "")) {
  errors.push("Container revision label must be a full commit SHA.");
}
if (!/^[0-9a-f]{40}$/.test(expectedRevision)) {
  errors.push("REAPER_EXPECTED_REVISION or EXPECTED_SHA must name the exact reviewed commit.");
} else if (metadata["org.opencontainers.image.revision"] !== expectedRevision) {
  errors.push("Container revision label does not match the exact reviewed commit.");
}

const fileProbe = spawnSync(
  "docker",
  [
    "run", "--rm", "--network", "none", "--read-only",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--entrypoint", "/nodejs/bin/node", image, "-e",
    "const fs=require('node:fs');const path=require('node:path');const top=fs.readdirSync('/opt/reaper').sort();let native=false;function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p);else if(e.name.endsWith('.node'))native=true;}}walk('/opt/reaper');if(process.version!=='v22.24.0'||process.versions.undici!=='6.29.2'||process.versions.openssl!=='3.5.10'||require('undici/package.json').version!=='6.29.1'||process.getuid()!==65532||native||fs.existsSync('/bin/sh')||fs.existsSync('/usr/local/bin/npm')||JSON.stringify(top)!==JSON.stringify(['dist','node_modules','package.json']))process.exit(2);",
  ],
  { encoding: "utf8" },
);
if (fileProbe.status !== 0) errors.push("Hardened container file/user probe failed.");

const readinessProbe = spawnSync(
  "docker",
  [
    "run", "--rm", "--network", "none", "--read-only",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--entrypoint", "/nodejs/bin/node", image, "dist/healthcheck.js",
  ],
  { encoding: "utf8" },
);
if (readinessProbe.status !== 1 || !readinessProbe.stderr.includes("Reaper Gateway readiness is unavailable.")) {
  errors.push("Unconfigured container readiness must fail closed without provider access.");
}

if (errors.length) {
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(`Reaper Gateway OCI runtime contract passed for ${image}.`);
}
