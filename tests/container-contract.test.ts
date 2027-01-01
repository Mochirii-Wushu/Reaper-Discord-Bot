import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dockerfile = readFileSync(resolve(root, "Dockerfile"), "utf8");
const dockerignore = readFileSync(resolve(root, ".dockerignore"), "utf8");
const contract = JSON.parse(readFileSync(resolve(root, "docs/operations/gateway-artifact.v1.json"), "utf8"));
const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const readme = readFileSync(resolve(root, "README.md"), "utf8");

describe("Gateway OCI artifact", () => {
  test("uses immutable multi-stage sources and an unprivileged production-only runtime", () => {
    expect(dockerfile).toMatch(/^# syntax=docker\/dockerfile:1\.18@sha256:[0-9a-f]{64}$/m);
    expect(dockerfile).toMatch(/oven\/bun:1\.3\.14-distroless@sha256:[0-9a-f]{64}/);
    expect(dockerfile).toMatch(/gcr\.io\/distroless\/nodejs22-debian13:nonroot@sha256:[0-9a-f]{64}/);
    expect(dockerfile).toContain('RUN ["/usr/local/bin/bun", "install", "--frozen-lockfile", "--production", "--ignore-scripts"]');
    expect(dockerfile).toContain('RUN ["/usr/local/bin/bun", "node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"]');
    expect(dockerfile.split(/\r?\n/).filter((line) => line.startsWith("RUN ")).every((line) => line.startsWith("RUN ["))).toBe(true);
    expect(dockerfile).toContain("USER 65532:65532");
    expect(dockerfile).toContain('ENTRYPOINT ["/nodejs/bin/node", "dist/index.js"]');
    expect(contract.build).toMatchObject({
      builderDistroless: true,
      builderShellIncluded: false,
      runtimeNodeVersion: "22.24.0",
      runtimeDistroless: true,
      runtimeShellIncluded: false,
      runtimePackageManagerIncluded: false,
    });
    expect(contract.source.entrypoint).toEqual(["/nodejs/bin/node", "dist/index.js"]);
    expect(contract.runtime.readinessCommand).toEqual(["/nodejs/bin/node", "dist/healthcheck.js"]);
    expect(contract.dependencyAudit).toMatchObject({
      rawJsonRequired: true,
      exceptionMatchFields: ["package", "advisoryUrl", "vulnerableVersions"],
    });
    expect(packageJson.scripts.check).toBe("bun run check:artifact && bun run audit:all && bun run typecheck && bun run test && bun run test:operations && bun run build && bun run release:check && bun run edge:contracts && bun run edge:fmt && bun run edge:check && bun run edge:test");
    expect(readme).toMatch(/^\s*bun install --frozen-lockfile --ignore-scripts\s*$/m);
    expect(readme).not.toMatch(/^\s*bun install(?! --frozen-lockfile --ignore-scripts\s*$).*$/m);
    expect(dockerfile).not.toMatch(/^EXPOSE\b/m);
  });

  test("ships the signed Node binary and only pinned Hummingbird runtime components", () => {
    const runtime = dockerfile.split("FROM scratch AS runtime")[1];
    expect(contract.build.platforms).toEqual(["linux/amd64"]);
    expect(contract.build.runtimeNodeSha256).toBe("72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e");
    expect(contract.build.runtimeLibraries.glibc.version).toBe("2.43-10.1.hum1");
    expect(contract.build.runtimeLibraries.libgcc.version).toBe("16.2.1-3.3.hum1");
    expect(Object.keys(contract.build.runtimeLibraries)).toEqual(["glibc", "libgcc", "libstdc++"]);
    expect(dockerfile).toContain(`ARG LIBRARY_IMAGE="${contract.build.runtimeLibrarySource}"`);
    expect(dockerfile).toContain(`ARG RPM_METADATA_IMAGE="${contract.build.libraryExtractor}"`);
    expect(runtime.match(/^COPY --from=node-source .+$/gm)).toEqual([
      "COPY --from=node-source /nodejs/bin/node /nodejs/bin/node",
      "COPY --from=node-source /nodejs/LICENSE /nodejs/LICENSE",
      "COPY --from=node-source /etc/passwd /etc/group /etc/nsswitch.conf /etc/",
    ]);
    expect(runtime).not.toMatch(/^RUN |^FROM /m);
    expect(runtime).toContain("COPY --from=metadata /metadata/rpmdb.sqlite /usr/lib/sysimage/rpm/rpmdb.sqlite");
    expect(dockerfile).toContain("'--justdb','--nodeps','--noscripts','--notriggers'");
    expect(dockerfile.match(/^ADD --chmod=0444 --checksum=sha256:[0-9a-f]{64} https:\/\/raw\.githubusercontent\.com\/gnutools\//gm)).toHaveLength(2);
  });

  test("keeps Red Hat release verification strict and the no-log exception confined to signed SBOM", () => {
    const verifier = readFileSync(resolve(root, "scripts/verify-runtime-inputs.mjs"), "utf8");
    expect(verifier).toContain('"verify", "--new-bundle-format=false", "--key", releaseKey, image');
    expect(verifier).toContain('c.optional?.Bundle?.SignedEntryTimestamp');
    expect(verifier).toContain('"verify-attestation", "--key", releaseKey, "--insecure-ignore-tlog", "--type", "spdxjson"');
    expect(verifier.match(/"--insecure-ignore-tlog"/g)).toHaveLength(1);
    expect(verifier).toContain('"keyless@distroless.iam.gserviceaccount.com"');
    expect(verifier).toContain('contract.runtimeLibraryIndex, contract.runtimeLibrarySource, contract.libraryExtractor');
  });

  test("keeps secrets and provider operations outside the build", () => {
    expect(dockerignore.split(/\r?\n/)[0]).toBe("**");
    expect(dockerfile).not.toMatch(/\b(?:ARG|ENV)\s+(?:DISCORD|SUPABASE|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)/i);
    expect(dockerfile).not.toMatch(/\b(?:register:guild|register-commands|curl|wget)\b/i);
  });

  test("keeps publication, deployment, and host selection disabled", () => {
    expect(contract.artifact).toMatchObject({
      registrySelected: false,
      publicationAuthorized: false,
      deploymentAuthorized: false,
    });
    expect(Object.values(contract.releaseGates)).toEqual(Object.values(contract.releaseGates).map(() => false));
  });
});
