# syntax=docker/dockerfile:1.18@sha256:dabfc0969b935b2080555ace70ee69a5261af8a8f1b4df97b9e7fbcf6722eddf

ARG BUN_IMAGE="oven/bun:1.3.14-distroless@sha256:c28c51287af70bab8e0b66fc4b6a30cfb92a727ebc88045223adc9f4c9d09307"
ARG NODE_IMAGE="gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533"
ARG LIBRARY_IMAGE="registry.access.redhat.com/hi/nodejs:22.24.0@sha256:7ff8cac0c6f575834092dfbd81a6392de9c0c0b3644c66b6edd394ea80d322d1"
ARG RPM_METADATA_IMAGE="registry.access.redhat.com/ubi10/ubi:10.3@sha256:4899a49568276cc5dfbf1e5baf0dab25668c9cedf8b4944963e1a872c8c8a02b"

FROM ${BUN_IMAGE} AS development-dependencies
WORKDIR /opt/reaper
COPY package.json bun.lock ./
RUN ["/usr/local/bin/bun", "install", "--frozen-lockfile", "--ignore-scripts"]

FROM ${BUN_IMAGE} AS production-dependencies
WORKDIR /opt/reaper
COPY package.json bun.lock ./
RUN ["/usr/local/bin/bun", "install", "--frozen-lockfile", "--production", "--ignore-scripts"]

FROM development-dependencies AS build
ARG BUILD_DATE
ARG VERSION
ARG VCS_REF
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN ["/usr/local/bin/bun", "-e", "for (const name of ['BUILD_DATE', 'VERSION']) { if (!process.env[name]) throw new Error(`${name} is required`); } if (!/^[0-9a-f]{40}$/.test(process.env.VCS_REF ?? '')) throw new Error('VCS_REF must be a full lowercase commit SHA');"]
RUN ["/usr/local/bin/bun", "node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"]
RUN ["/usr/local/bin/bun", "-e", "const { existsSync } = require('node:fs'); for (const path of ['dist/index.js', 'dist/healthcheck.js']) { if (!existsSync(path)) throw new Error(`${path} is missing`); }"]

# Only the verified Node executable and static account files come from this stage.
FROM ${NODE_IMAGE} AS node-source

# Copy only the patched libraries, not the source image's Node, npm or shell.
FROM ${LIBRARY_IMAGE} AS libraries

# Keep original RPM headers for the three copied components only. No install,
# package scripts, triggers or package manager are retained in the final stage.
FROM ${RPM_METADATA_IMAGE} AS metadata
USER 0
COPY --from=libraries /usr/lib/sysimage/rpm/rpmdb.sqlite /metadata/rpmdb.sqlite
RUN ["/usr/bin/python3", "-c", "import sqlite3,subprocess as s; rpm=['/usr/bin/rpm','--dbpath','/metadata']; keep={'glibc','libgcc','libstdc++'}; names=s.check_output(rpm+['-qa','--qf','%{NAME}\\n'],text=True).splitlines(); assert keep<=set(names); s.run(rpm+['-e','--allmatches','--justdb','--nodeps','--noscripts','--notriggers']+sorted(set(names)-keep),check=True); c=sqlite3.connect('/metadata/rpmdb.sqlite'); c.execute('VACUUM'); assert c.execute('PRAGMA journal_mode=DELETE').fetchone()[0]=='delete'; assert c.execute('PRAGMA integrity_check').fetchone()[0]=='ok'; c.close(); found=s.check_output(rpm+['-qa','--qf','%{NAME} %{VERSION}-%{RELEASE} %{ARCH}\\n'],text=True).splitlines(); assert set(found)=={'glibc 2.43-10.1.hum1 x86_64','libgcc 16.2.1-3.3.hum1 x86_64','libstdc++ 16.2.1-3.3.hum1 x86_64'}"]

FROM scratch AS runtime
COPY --from=node-source /nodejs/bin/node /nodejs/bin/node
COPY --from=node-source /nodejs/LICENSE /nodejs/LICENSE
COPY --from=node-source /etc/passwd /etc/group /etc/nsswitch.conf /etc/
COPY --from=libraries /etc/os-release /etc/os-release
COPY --from=libraries /usr/lib64/ld-linux-x86-64.so.2 /usr/lib64/libc.so.6 /usr/lib64/libm.so.6 /usr/lib64/libdl.so.2 /usr/lib64/libpthread.so.0 /lib64/
COPY --from=libraries /usr/lib64/libgcc_s-16-20261029.so.1 /lib64/libgcc_s.so.1
COPY --from=libraries /usr/lib64/libstdc++.so.6.0.36 /lib64/libstdc++.so.6
COPY --from=metadata /metadata/rpmdb.sqlite /usr/lib/sysimage/rpm/rpmdb.sqlite
COPY --from=metadata /usr/share/licenses/glibc/COPYING /usr/share/licenses/glibc/COPYING.LIB /usr/share/licenses/glibc/
COPY --from=metadata /usr/share/licenses/libgcc/COPYING /usr/share/licenses/libgcc/COPYING3 /usr/share/licenses/libgcc/COPYING3.LIB /usr/share/licenses/libgcc/COPYING.RUNTIME /usr/share/licenses/libgcc/
ADD --chmod=0444 --checksum=sha256:b22a69aa3f80a5201818c66cb0df0f25f9fa13cf5861b0093a058dbd12d50dce https://raw.githubusercontent.com/gnutools/glibc/glibc-2.43/LICENSES /usr/share/licenses/glibc/LICENSES
ADD --chmod=0444 --checksum=sha256:a9bdde5616ecdd1e980b44f360600ee8783b1f99b8cc83a2beb163a0a390e861 https://raw.githubusercontent.com/gnutools/gcc/releases/gcc-16.2.0/COPYING.LIB /usr/share/licenses/libgcc/COPYING.LIB

ARG BUILD_DATE
ARG VERSION
ARG VCS_REF
LABEL org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.description="Persistent Mōchirīī Discord Gateway worker" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.source="https://github.com/Mochirii-Wushu/Reaper-Discord-Bot" \
      org.opencontainers.image.title="Mōchirīī Reaper Gateway worker" \
      org.opencontainers.image.version="${VERSION}"

ENV NODE_ENV=production \
    REAPER_HEALTH_STATE_PATH=/tmp/mochirii-reaper-readiness.json \
    REAPER_HEALTH_HEARTBEAT_MS=30000 \
    REAPER_HEALTH_MAX_AGE_MS=90000
WORKDIR /opt/reaper
COPY --from=build --chown=65532:65532 /opt/reaper/dist ./dist
COPY --from=production-dependencies --chown=65532:65532 /opt/reaper/node_modules ./node_modules
COPY --chown=65532:65532 package.json ./package.json

USER 65532:65532
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["/nodejs/bin/node", "dist/healthcheck.js"]
ENTRYPOINT ["/nodejs/bin/node", "dist/index.js"]
