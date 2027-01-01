# Reaper Gateway OCI artifact

## Scope

This packet makes the persistent Gateway worker buildable as one immutable OCI
image. The separately prepared host/supervisor/credential candidate is in
[`GATEWAY-DEPLOYMENT.md`](GATEWAY-DEPLOYMENT.md). Neither packet publishes or
deploys an image, registers Discord commands, changes Discord configuration, or
sends a Discord message.

The Website repository remains the production owner of slash-command Edge
Functions. This image contains only the Reaper Gateway process already owned by
this repository: legacy welcome DMs, the default-disabled pending-verification
forwarder and the disabled minimal public-member/monthly-snapshot consumers.
The latter use Website's existing public reader, not a new selector or legacy
poll. Their activation remains separate from source or image publication.

## Reproducible build contract

The Linux amd64 build pins the Dockerfile frontend, distroless Bun builder,
original signed Node 22.24.0 binary source, and Red Hat Hardened Images
Hummingbird library source and UBI metadata tool by exact digest. It retains
only seven vendor ELF files from glibc 2.43-10.1.hum1 and GCC 16.2.1-3.3.hum1.
The Hummingbird Node, shell, npm, SQLite and dynamically linked OpenSSL are
not copied. Node uses its original bundled root certificates and dependencies.
The RPM tool runs only in a discarded build stage, preserving the original
three package headers, removing unrelated metadata with --justdb, no scripts
or triggers, and compacting the database. Package headers identify the source
RPM/version of the copied runtime components, not a complete package install.

Verify both Red Hat exact library digests and the UBI tool with the fixed vendor
release key and its private Rekor verification key, using `node scripts/verify-runtime-inputs.mjs`
with Cosign 3.1.3. The published key IDs and hashes are recorded in the artifact
contract. The official Red Hat UBI RPM used to acquire the public Rekor key is
`redhat-release-10.3-15.el10.x86_64.rpm` (SHA256
`aa007c5aa1f67d4768c19c4f05a5a8f7d68ccf8087499acaab2d72cf69fe49f0`),
obtained from the [public UBI repository](https://cdn-ubi.redhat.com/content/public/ubi/dist/ubi10/10/x86_64/baseos/os/Packages/r/).
The release signatures bind exact digests and verified private-log timestamp.
The [vendor signed SPDX SBOM](https://hummingbird-project.io/docs/using/verifying-images/)
contains no transparency-log entry, so its separate signed package check uses
vendor-documented no-log mode; it never substitutes for release verification.
The original distroless Node keyless verification remains unchanged.

Red Hat's [RHSA-2026:95581](https://access.redhat.com/errata/RHSA-2026:95581)
fixes CVE-2026-114690, -114691, -115455 and -115456 in GCC 16.2.1-3.2.hum1;
[RHSA-2026:100125](https://access.redhat.com/errata/RHSA-2026:100125) fixes
CVE-2026-125709 in 16.2.1-3.3.hum1. For glibc,
[RHSA-2026:111924](https://access.redhat.com/errata/RHSA-2026:111924) fixes
CVE-2026-121757 in 2.43-9.7.hum1 and
[RHSA-2026:121572](https://access.redhat.com/errata/RHSA-2026:121572) fixes
CVE-2026-145112 in 2.43-10.1.hum1. The vendor's
[CVE-2026-159686](https://access.redhat.com/security/cve/CVE-2026-159686)
assessment marks its Hardened Images native GCC packages not affected; the
Cortex-M code-generation path cannot apply to this Linux amd64 runtime.
These are supplier-version assertions, not a substitute for final native scan.

The exact corresponding-source image is recorded separately in the contract;
its endpoint is public but no signature was available during review. Its two
source RPM payloads were content-hash verified (`gcc` SHA256
`fddf36d6e7ed09f9cce3f5b3e807fa3ee948f2aae4775d988cef1fad18abcd0c`, `glibc`
SHA256 `5ead44fddd4f8a1138cc8795f95987bc61622e7566c383090bc765c3ccd8c551`).
The vendor source headers record aarch64 build architecture, not an independent
amd64 reproduction. All five selected GCC COPYING texts and the exact glibc
LICENSES were compared byte-for-byte by SHA256 with their extracted source tar
notices; the resulting hashes match the retained files. The two general glibc
GPL/LGPL texts come from the signed UBI metadata stage. The source-only image
is not a build input. Preserve
license texts and corresponding-source access before any registry publication;
check source-image integrity and redistribution obligations separately. The
runtime retains UBI generic GPL/LGPL and GCC runtime exception texts and pin-
checked upstream glibc 2.43 notices and GCC 16.2.0 LGPL text. Re-scan native
package and actual image data, verify every binary hash and ELF architecture,
then test ABI, shutdown, recovery, and the unchanged deployment contract.

An operator may build locally without publishing:

```sh
docker build --platform linux/amd64 \
  --build-arg BUILD_DATE="$(git show -s --format=%cI HEAD)" \
  --build-arg VERSION="$(node -p \"require('./package.json').version\")" \
  --build-arg VCS_REF="$(git rev-parse HEAD)" \
  --tag mochirii-reaper-gateway:local \
  .

REAPER_CONTAINER_IMAGE=mochirii-reaper-gateway:local \
REAPER_EXPECTED_REVISION="$(git rev-parse HEAD)" \
bun run check:container
```

The three OCI metadata arguments are mandatory. `VCS_REF` must be a full
40-character commit SHA, and the runtime checker requires it to equal the
separately supplied reviewed revision. Build only from a clean exact checkout.
Revalidate every base-image tag, digest, supported architecture, and current
security advisory before publication. Run the pinned input signature check.
A digest prevents silent drift but does not make an old base permanently safe.

Both dependency audit scopes are mandatory in CI and locally:

```sh
bun run audit:production
bun run audit:complete
```

High and critical findings fail. The exact bounded exception contract and
expiry policy are in `SECURITY.md` and
`security/dependency-audit-exceptions.v1.json`.

Pull-request CI checks out and verifies the exact reviewed head before building;
it never labels a synthetic merge commit as the reviewed source.

## Runtime contract

- Run as the image's numeric `65532:65532` nonroot user; never override it with root.
- Use a read-only root filesystem, drop every Linux capability, and enable
  `no-new-privileges`.
- Provide a small writable, memory-backed `/tmp` for the readiness file.
- Do not publish a port. Reaper initiates an outbound Discord Gateway
  connection and has no inbound HTTP service.
- Use `/nodejs/bin/node dist/healthcheck.js` as an exec health/readiness probe.
- Send `SIGTERM` for shutdown. The worker removes readiness state and closes
  the Gateway client before exiting.
- Inject runtime secrets from the approved host secret boundary. The prepared
  host flow uses a root-owned mode-0600 file outside source, read only by Docker
  Compose. Do not bake secrets into image layers, templates, user-data, command
  arguments, labels, logs, or deployment manifests.
- Preserve only Discord `Guilds` and `GuildMembers` intents. Keep pending
  verification forwarding disabled unless its separate release packet is
  approved.

A provider-neutral supervisor configuration must implement the equivalent of:

```text
read_only_root_filesystem = true
tmpfs /tmp = rw,noexec,nosuid,nodev,size=16m
capabilities = []
no_new_privileges = true
restart = on-failure with bounded backoff
healthcheck = /nodejs/bin/node dist/healthcheck.js
stop_signal = SIGTERM
```

## Publication gate

No publication is authorized by this source packet. The final image must have
zero unapproved critical or high vulnerability findings at the release scan;
source dependency exceptions do not suppress final-image findings. A later
exact approval must
name the reviewed source commit and tree, target registry/repository, target
platforms, build arguments, immutable output digest, SBOM, provenance
attestation, retention policy, and signer/identity. BuildKit publication should
use its SBOM and provenance attestations. The published digest must be read back
from the registry before deployment is considered.

## Dormant hosted publisher

The manual-only workflow `.github/workflows/gateway-image.yml` prepares and
publishes only `ghcr.io/mochirii-wushu/reaper-discord-bot` for `linux/amd64`.
This exact registry dependency is a necessary source-origin exception requiring
the owner's explicit approval. Existing pull-request CI remains read-only. The
workflow's capabilities are not a record of live publication. Preserve actual
historical runs and receipts separately; a successful source-CI image build is
not a published, accepted release or permission for another manual run.

The converter is pinned to an upstream retained version tag and exact digest.
Its public manifest matched the recorded index and Linux/amd64 child during
the 26 October 2026 source review. Immutable tags favor fixed bytes over daily
security updates; metadata alone proves neither binary version, provenance nor
security. Recheck availability and available security evidence before a release.
Required Linux CI checks the converter's actual version and architecture, then
performs an offline Docker/OCI/Docker archive round trip as the nonroot runner
with isolated mounts and no credentials. The converted worker must retain its
original image configuration ID and pass the existing offline runtime checks.
The exact CI source is bound by the publication checker, including its original
permissions, source checks and mandatory baseline. Local source tests do not
establish that this Linux check ran. This preflight does not prove preservation
of the publisher's complete attested OCI index; the unchanged promotion and
registry attestation checks below remain required.

Before dispatch, approve the exact source commit/tree and the narrow short-lived
`GITHUB_TOKEN` packages/attestations/OIDC publication exception. It authorizes
only image, signature, SBOM, and provenance publication, with no GitHub content
writes, deployment, package visibility change, deletion, secrets, host, or Discord
actions. Independently configure and verify protected main and the pre-existing
`gateway-image-publication` environment: only reviewer `xartaiusx`, no administrator
bypass, and protected branches only. The sole permitted dispatcher and reviewer
are the same owner, so `prevent_self_review: false` must be explicit in that
approval; do not assume an automatically created environment is protected.

The unprivileged build job checks the exact current protected-main source and
existing environment before running the full baseline. It verifies the pinned
runtime base signature, exports one BuildKit OCI archive with SBOM and maximum
provenance, converts its runnable platform to a temporary Docker archive, and
scans that same runnable image at every severity without ignore rules. The
validator rejects every detected secret and high/critical vulnerabilities,
including unfixed findings, before recording or uploading evidence; lower
vulnerability findings remain visible in the report. Scan execution errors fail.
The build then runs the existing offline
container check. Its immutable CI artifact retains the archive, scan, SPDX SBOM,
tool/build metadata, raw OCI index, and source/file hashes for 30 days. The archive
file hash and OCI index digest are different identities and both are checked.

After the environment review, the publication job downloads that exact artifact
ID, checks its source/evidence hashes and one-hour age bound, and independently
reads its actual OCI index. Immediately before the first registry write, it
rechecks current main, protections, and environment. Skopeo copies all manifests
with preserved digests; it aborts rather than rebuilding or dropping attestations.
The commit/run/attempt tag must be absent, even if an existing tag points at the
same digest. There is no mutable latest tag or automatic overwrite/retry.

The publisher reads back the registry index byte-for-byte, signs the exact
digest, and verifies keyless signature, signed provenance, and signed SPDX SBOM against this
canonical workflow, approved source commit, and main ref. A failed publication
may leave an unaccepted artifact: preserve evidence and obtain reconciliation
approval rather than deleting, overwriting, retrying, or deploying it. Retain
accepted, deployed, and rollback digests; no retention deletion is automated.

New container packages are private by default. Package visibility is never
changed by this workflow. Anonymous host pull requires separately approved public
visibility; otherwise provision an approved protected read-only pull credential.
A downloaded CI archive alone does not satisfy the deployment registry-digest
and attestation contract.

Primary specifications: [GitHub image publication](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images),
[OCI attestations](https://docs.docker.com/build/metadata/attestations/attestation-storage/),
[Skopeo digest-preserving copy](https://github.com/containers/skopeo/blob/main/docs/skopeo-copy.1.md),
and [GitHub attestation verification](https://cli.github.com/manual/gh_attestation_verify).

## Deployment and cost gate

A DigitalOcean host template is documented separately. This source packet does
not certify the existence, readiness or installed image of an actual host.
For an existing approved host, revalidate its state without provisioning a
replacement or resetting prior action allowances. Before deployment, record
and approve:

1. host and region, recurring cost, quota, and ownership;
2. exact immutable image digest and verified attestations;
3. least-privilege secret source and rotation/revocation procedure;
4. exact Discord application, guild, Server Members Intent readback, and bot
   permissions without Administrator, Message Content, Presences, or role
   mutation;
5. supervisor definition, resource limits, outbound network policy, monitoring,
   alert ownership, restart/backoff limits, and log retention/redaction;
6. encrypted recovery/backup needs for private durable forwarding spool and
   credentials, recovery steps, and an offline workstation-independence test;
7. previous immutable digest and the rollback decision owner.

Deployment must not register commands or change the Interactions endpoint.
Start with pending-verification forwarding disabled. Verify a healthy Gateway
session without sending a synthetic member event or Discord message.

## Rollback

Rollback is an image-digest change, not a rebuild. Stop the candidate, restore
the recorded previous digest and its exact secret/config version, wait for the
exec readiness probe, and confirm one active Gateway session. If no prior worker
exists, rollback means stop the candidate and leave the service absent; do not
improvise another host or use a workstation as production runtime.

Never delete image evidence, provider audit records, or redacted incident logs
needed to explain the attempted release.

## Workstation independence

Production may depend only on the approved host, immutable image, provider
secret boundary, private persistent spool, Discord, and the explicitly enabled
HTTPS forwarder. It must not
read this checkout, `.env.local`, a local scheduler, editor process, LAN service,
or workstation filesystem. Turning off the development workstation must not
interrupt the Gateway worker.
