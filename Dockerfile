# syntax=docker/dockerfile:1.18@sha256:dabfc0969b935b2080555ace70ee69a5261af8a8f1b4df97b9e7fbcf6722eddf

ARG BUN_IMAGE="oven/bun:1.3.14-distroless@sha256:c28c51287af70bab8e0b66fc4b6a30cfb92a727ebc88045223adc9f4c9d09307"
ARG NODE_IMAGE="gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533"
ARG LIBRARY_IMAGE="ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09"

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

# Hashes are from the signed Noble security index. Extraction never runs package scripts.
FROM ${LIBRARY_IMAGE} AS libraries
WORKDIR /packages
ADD --checksum=sha256:d8a19cfaa7f524f8027ba84763c984c2ca1667cc73f22c8bf9b9f8160e1019b6 https://security.ubuntu.com/ubuntu/pool/main/g/glibc/libc6_2.39-0ubuntu8.14_amd64.deb /libc6.deb
RUN ["/usr/bin/dpkg-deb", "--raw-extract", "/libc6.deb", "/packages/libc6"]
ADD --checksum=sha256:7f73898296df2842701361260233d9938c7d3b4a8bbdf358db315ad7f156f193 https://security.ubuntu.com/ubuntu/pool/main/g/gcc-14/libgcc-s1_14.2.0-4ubuntu2~24.04.2_amd64.deb /libgcc-s1.deb
RUN ["/usr/bin/dpkg-deb", "--raw-extract", "/libgcc-s1.deb", "/packages/libgcc-s1"]
ADD --checksum=sha256:6bbdae98df0b6ecaa52f552a6c09669f9b36421fa7f1062b364b08eef4caf82d https://security.ubuntu.com/ubuntu/pool/main/g/gcc-14/libstdc++6_14.2.0-4ubuntu2~24.04.2_amd64.deb /libstdc++6.deb
RUN ["/usr/bin/dpkg-deb", "--raw-extract", "/libstdc++6.deb", "/packages/libstdc++6"]

FROM scratch AS runtime
COPY --from=node-source /nodejs/bin/node /nodejs/bin/node
COPY --from=node-source /nodejs/LICENSE /nodejs/LICENSE
COPY --from=node-source /etc/passwd /etc/group /etc/
COPY --from=libraries /usr/lib/os-release /etc/os-release
COPY --from=libraries /etc/nsswitch.conf /etc/nsswitch.conf
COPY --from=libraries /packages/libc6/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 /lib64/ld-linux-x86-64.so.2
COPY --from=libraries /packages/libc6/usr/lib/x86_64-linux-gnu/libc.so.6 /packages/libc6/usr/lib/x86_64-linux-gnu/libm.so.6 /packages/libc6/usr/lib/x86_64-linux-gnu/libdl.so.2 /packages/libc6/usr/lib/x86_64-linux-gnu/libpthread.so.0 /lib/x86_64-linux-gnu/
COPY --from=libraries /packages/libgcc-s1/usr/lib/x86_64-linux-gnu/libgcc_s.so.1 /lib/x86_64-linux-gnu/
COPY --from=libraries /packages/libstdc++6/usr/lib/x86_64-linux-gnu/libstdc++.so.6 /lib/x86_64-linux-gnu/libstdc++.so.6
COPY --from=libraries /packages/libc6/DEBIAN/control /var/lib/dpkg/status.d/libc6
COPY --from=libraries /packages/libc6/usr/share/doc/libc6/copyright /usr/share/doc/libc6/copyright
COPY --from=libraries /packages/libgcc-s1/DEBIAN/control /var/lib/dpkg/status.d/libgcc-s1
COPY --from=libraries /usr/share/doc/gcc-14-base/copyright /usr/share/doc/gcc-14-base/copyright
COPY --from=libraries /packages/libstdc++6/DEBIAN/control /var/lib/dpkg/status.d/libstdc++6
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
