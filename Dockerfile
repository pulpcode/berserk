# ==============================================================================
# Axon 主应用镜像（非 root + 宿主机兄弟容器 DooD 标准构建）
# ==============================================================================
FROM node:24-bookworm-slim AS base
# Bootstrap HTTPS for apt before Debian's ca-certificates package is installed.
RUN mkdir -p /etc/ssl/certs && node -p 'require("node:tls").rootCertificates.join("\n")' > /etc/ssl/certs/ca-certificates.crt
ARG DEBIAN_MIRROR=https://deb.debian.org
RUN sed -i "s|http://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && sed -i "s|https://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources

FROM base AS builder
# tree-sitter compiles a native Node addon on Linux.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
ARG NPM_REGISTRY=https://registry.npmjs.org
WORKDIR /build/apps/axon

COPY apps/axon/package.json apps/axon/package-lock.json ./
RUN npm_package_config_node_gyp_nodedir=/usr/local npm ci --no-audit --registry="${NPM_REGISTRY}"

COPY release /build/release
COPY apps/axon /build/apps/axon
RUN npm run build && npm prune --omit=dev --no-audit --registry="${NPM_REGISTRY}"

FROM base AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 ca-certificates curl \
    && (apt-get install -y --no-install-recommends docker-cli || apt-get install -y --no-install-recommends docker.io) \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=Asia/Shanghai

WORKDIR /app
COPY --chown=1000:1000 --from=builder /build/release /app/release
COPY --chown=1000:1000 --from=builder /build/apps/axon/package.json /app/apps/axon/package.json
COPY --chown=1000:1000 --from=builder /build/apps/axon/node_modules /app/apps/axon/node_modules
COPY --chown=1000:1000 --from=builder /build/apps/axon/dist /app/apps/axon/dist
COPY --chown=1000:1000 --from=builder /build/apps/axon/src /app/apps/axon/src
COPY --chown=1000:1000 --from=builder /build/apps/axon/extension /app/apps/axon/extension
COPY --chown=1000:1000 --from=builder /build/apps/axon/scripts /app/apps/axon/scripts
COPY --chown=1000:1000 --from=builder /build/apps/axon/fixtures /app/apps/axon/fixtures
COPY --chown=1000:1000 --from=builder /build/apps/axon/config /app/apps/axon/config

RUN touch /app/release/.managed-deployment \
    && mkdir -p /data /config /backups \
    && chown 1000:1000 /data /config /backups

USER 1000:1000
WORKDIR /app/apps/axon
EXPOSE 4316

CMD ["node", "--import", "tsx", "src/server/main.ts"]
