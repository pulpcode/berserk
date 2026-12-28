FROM python:3.12.11-slim-bookworm

ARG DEBIAN_MIRROR=https://deb.debian.org
# Pinned Chromium Headless Shell build aligned with apps/axon/node_modules/playwright-core/browsers.json
# (chromium-headless-shell r1243 / browserVersion 153.0.8010.12 verified in V1.1).
# Supports linux/amd64 and linux/arm64 via Playwright CfT layout:
#   ${PLAYWRIGHT_CDN}/builds/cft/${HEADLESS_SHELL_VERSION}/<cft_path>
# Override PLAYWRIGHT_CDN for intranet mirror bases or HEADLESS_SHELL_URL for an exact archive URL.
ARG TARGETARCH
ARG HEADLESS_SHELL_REVISION=1243
ARG HEADLESS_SHELL_VERSION=153.0.8010.12
ARG PLAYWRIGHT_CDN=https://cdn.playwright.dev
ARG HEADLESS_SHELL_URL=

RUN sed -i "s|http://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && sed -i "s|https://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip \
      fonts-noto-cjk fontconfig \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 \
      libdbus-1-3 libdrm2 libexpat1 libgbm1 libglib2.0-0 libnspr4 libnss3 \
      libpango-1.0-0 libx11-6 libx11-xcb1 libxcb1 libxcomposite1 libxdamage1 \
      libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "${arch}" in \
      amd64) cft_path="linux64/chrome-headless-shell-linux64.zip"; bin_rel="chrome-headless-shell-linux64/chrome-headless-shell" ;; \
      arm64) cft_path="linux-arm64/chrome-headless-shell-linux-arm64.zip"; bin_rel="chrome-headless-shell-linux-arm64/chrome-headless-shell" ;; \
      *) echo "Unsupported architecture: ${arch}" >&2; exit 1 ;; \
    esac; \
    cdn_base="${PLAYWRIGHT_CDN%/}"; \
    url="${HEADLESS_SHELL_URL:-${cdn_base}/builds/cft/${HEADLESS_SHELL_VERSION}/${cft_path}}"; \
    mkdir -p /opt/axon-browser/bin; \
    curl -fsSL --retry 3 "${url}" -o /tmp/headless-shell.zip; \
    unzip -q /tmp/headless-shell.zip -d /opt/axon-browser/bin; \
    rm -f /tmp/headless-shell.zip; \
    bin_path="/opt/axon-browser/bin/${bin_rel}"; \
    if [ ! -f "${bin_path}" ]; then \
      bin_path="$(find /opt/axon-browser/bin -type f \( -name 'chrome-headless-shell' -o -name 'headless_shell' \) | head -n 1)"; \
    fi; \
    test -n "${bin_path}" && test -f "${bin_path}"; \
    chmod 0755 "${bin_path}"; \
    ln -sf "${bin_path}" /usr/local/bin/chrome-headless-shell; \
    fc-cache -f >/dev/null 2>&1 || true

COPY browser-container-bridge.py entrypoint.sh /opt/axon-browser/
RUN chmod 0555 /opt/axon-browser /opt/axon-browser/browser-container-bridge.py /opt/axon-browser/entrypoint.sh

ENV HOME=/tmp LANG=zh_CN.UTF-8 LC_ALL=C.UTF-8 PYTHONDONTWRITEBYTECODE=1
WORKDIR /tmp
USER 1000:1000
CMD ["/opt/axon-browser/entrypoint.sh"]
