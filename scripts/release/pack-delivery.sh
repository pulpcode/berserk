#!/usr/bin/env bash
# ==============================================================================
# Axon 本地一键构建与离线交付打包脚本（不依赖 GitHub Actions / GHCR）
#
# 适用环境：任何安装了 Docker 且可访问公网或企业私有软件源的构建机（x86_64 或 aarch64）。
# 产出内容：
#   1. axon-file-runtime:<ver>   （文件与代码执行沙盒镜像）
#   2. axon-skill-scanner:<ver>  （内置只读规则的技能静态扫描镜像）
#   3. axon:<ver>                （非 root 主应用镜像，绑定上述两个镜像的精确摘要）
#   4. dist-release/axon-<ver>-<arch>[.tar.gz] 自包含离线交付包
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd -P)"

fail() { printf '打包失败：%s\n' "$*" >&2; exit 1; }
info() { printf '[pack] %s\n' "$*"; }

normalize_arch() {
  case "$1" in
    x86_64|amd64|linux/amd64)  printf 'amd64' ;;
    aarch64|arm64|linux/arm64) printf 'arm64' ;;
    *) fail "不支持的目标架构：$1（仅支持 amd64/x86_64 或 arm64/aarch64）" ;;
  esac
}

show_help() {
  cat <<'EOF'
Axon 本地一键构建与离线交付包生成脚本

用法：
  ./scripts/release/pack-delivery.sh [选项]

选项：
  --arch <amd64|arm64>       目标架构（默认取当前 Docker 守护进程架构）
  --version <标签>           覆盖镜像与交付包版本号（默认读取 release/product.json）
  --output <目录>            交付包输出目录（默认 <仓库根>/dist-release）
  --npm-registry <URL>       自定义 npm 镜像源（默认 https://registry.npmjs.org）
  --debian-mirror <URL>      自定义 Debian apt 镜像源（默认 https://deb.debian.org）
  --pip-index-url <URL>      自定义 PyPI 镜像源（默认 https://pypi.org/simple）
  --playwright-cdn <URL>     自定义 Playwright CfT 镜像基址（默认 https://cdn.playwright.dev）
  --headless-shell-url <URL> 指定 Headless Shell 离线压缩包完整 URL（覆盖架构拼接）
  --with-browser             额外构建并打包第 4 镜像 axon-browser-runtime（Chromium Headless Shell）
  --skip-probes              跳过构建后的沙盒与扫描容器试运行探针
  --no-archive               仅生成交付文件夹，不压缩外层 .tar.gz
  -h, --help                 显示本帮助
EOF
}

ARCH_OPT=""
VERSION_OPT=""
OUT_ROOT="${REPO_ROOT}/dist-release"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"
DEBIAN_MIRROR="${DEBIAN_MIRROR:-https://deb.debian.org}"
PIP_INDEX_URL="${PIP_INDEX_URL:-https://pypi.org/simple}"
PLAYWRIGHT_CDN="${PLAYWRIGHT_CDN:-}"
HEADLESS_SHELL_URL="${HEADLESS_SHELL_URL:-}"
SKIP_PROBES=false
NO_ARCHIVE=false
WITH_BROWSER=false

while [ $# -gt 0 ]; do
  case "$1" in
    --arch)               [ $# -ge 2 ] || fail "--arch 缺少值"; ARCH_OPT="$2"; shift 2 ;;
    --version)            [ $# -ge 2 ] || fail "--version 缺少值"; VERSION_OPT="$2"; shift 2 ;;
    --output)             [ $# -ge 2 ] || fail "--output 缺少值"; OUT_ROOT="$2"; shift 2 ;;
    --npm-registry)       [ $# -ge 2 ] || fail "--npm-registry 缺少值"; NPM_REGISTRY="$2"; shift 2 ;;
    --debian-mirror)      [ $# -ge 2 ] || fail "--debian-mirror 缺少值"; DEBIAN_MIRROR="$2"; shift 2 ;;
    --pip-index-url)      [ $# -ge 2 ] || fail "--pip-index-url 缺少值"; PIP_INDEX_URL="$2"; shift 2 ;;
    --playwright-cdn)     [ $# -ge 2 ] || fail "--playwright-cdn 缺少值"; PLAYWRIGHT_CDN="$2"; shift 2 ;;
    --headless-shell-url) [ $# -ge 2 ] || fail "--headless-shell-url 缺少值"; HEADLESS_SHELL_URL="$2"; shift 2 ;;
    --with-browser)       WITH_BROWSER=true; shift ;;
    --skip-probes)        SKIP_PROBES=true; shift ;;
    --no-archive)         NO_ARCHIVE=true; shift ;;
    -h|--help)            show_help; exit 0 ;;
    *)                    fail "未知参数：$1（运行 --help 查看说明）" ;;
  esac
done

command -v docker >/dev/null 2>&1 || fail "未检测到 docker 命令。"
docker info >/dev/null 2>&1 || fail "无法连接 Docker 守护进程，请确认 Docker 已启动。"

if [ -n "${ARCH_OPT}" ]; then
  ARCH="$(normalize_arch "${ARCH_OPT}")"
else
  DAEMON_ARCH="$(docker version --format '{{.Server.Arch}}' 2>/dev/null || uname -m)"
  ARCH="$(normalize_arch "${DAEMON_ARCH}")"
fi
PLATFORM="linux/${ARCH}"

read_product_field() {
  local field="$1"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get(sys.argv[2]) or "")' \
    "${REPO_ROOT}/release/product.json" "${field}"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

PRODUCT_NAME="$(read_product_field name)"
PRODUCT_VERSION="${VERSION_OPT:-$(read_product_field version)}"
PRODUCT_VERSION="${PRODUCT_VERSION:-dev}"
if ! printf '%s' "${PRODUCT_VERSION}" | grep -Eq '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$'; then
  fail "版本号 ${PRODUCT_VERSION} 格式不合法。"
fi
GIT_REVISION="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || printf 'packaged')"

# 校验技能扫描规则摘要未损坏
RULES_FILE="${REPO_ROOT}/apps/axon/fixtures/skill-scanning/rules.yaml"
RULES_MANIFEST="${REPO_ROOT}/apps/axon/fixtures/skill-scanning/manifest.json"
EXPECTED_RULES_DIGEST="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["rulesDigest"])' "${RULES_MANIFEST}")"
ACTUAL_RULES_DIGEST="$(sha256_file "${RULES_FILE}")"
[ "${EXPECTED_RULES_DIGEST}" = "${ACTUAL_RULES_DIGEST}" ] || fail "扫描规则文件摘要与 manifest.json 不匹配。"

RUNTIME_TAG="axon-file-runtime:${PRODUCT_VERSION}"
SCANNER_TAG="axon-skill-scanner:${PRODUCT_VERSION}"
BROWSER_TAG="axon-browser-runtime:${PRODUCT_VERSION}"
APP_TAG="axon:${PRODUCT_VERSION}"
BROWSER_ID=""

info "目标平台：${PLATFORM} | 产品版本：${PRODUCT_VERSION} | 提交：${GIT_REVISION:0:12}"

# 1. 构建沙盒执行镜像
info "1/5 正在构建文件执行沙盒镜像 ${RUNTIME_TAG} ..."
docker build --platform "${PLATFORM}" \
  --build-arg "DEBIAN_MIRROR=${DEBIAN_MIRROR}" \
  --build-arg "PIP_INDEX_URL=${PIP_INDEX_URL}" \
  -t "${RUNTIME_TAG}" \
  "${REPO_ROOT}/apps/axon/execution-image"

# 2. 构建技能扫描镜像（基于刚构建的沙盒执行镜像，内置只读 rules.yaml）
info "2/5 正在构建技能静态扫描镜像 ${SCANNER_TAG} ..."
docker build --platform "${PLATFORM}" \
  --build-arg "RUNTIME_IMAGE=${RUNTIME_TAG}" \
  --build-arg "PIP_INDEX_URL=${PIP_INDEX_URL}" \
  -f "${REPO_ROOT}/apps/axon/scripts/skills-scanner/Dockerfile" \
  -t "${SCANNER_TAG}" \
  "${REPO_ROOT}/apps/axon"

RUNTIME_ID="$(docker image inspect --format '{{.Id}}' "${RUNTIME_TAG}")"
SCANNER_ID="$(docker image inspect --format '{{.Id}}' "${SCANNER_TAG}")"

if [ "${WITH_BROWSER}" = true ]; then
  info "2b/5 正在构建托管浏览器镜像 ${BROWSER_TAG}（单一 Chromium Headless Shell）..."
  BROWSER_BUILD_ARGS=(--platform "${PLATFORM}" --build-arg "DEBIAN_MIRROR=${DEBIAN_MIRROR}")
  if [ -n "${PLAYWRIGHT_CDN}" ]; then
    BROWSER_BUILD_ARGS+=(--build-arg "PLAYWRIGHT_CDN=${PLAYWRIGHT_CDN}")
  fi
  if [ -n "${HEADLESS_SHELL_URL}" ]; then
    BROWSER_BUILD_ARGS+=(--build-arg "HEADLESS_SHELL_URL=${HEADLESS_SHELL_URL}")
  fi
  docker build "${BROWSER_BUILD_ARGS[@]}" \
    -t "${BROWSER_TAG}" \
    "${REPO_ROOT}/apps/axon/browser-image"
  BROWSER_ID="$(docker image inspect --format '{{.Id}}' "${BROWSER_TAG}")"
fi

# 3. 真实容器隔离与功能探针验证
if [ "${SKIP_PROBES}" = false ]; then
  info "3/5 正在执行沙盒与扫描镜像隔离探针自检..."
  docker run --rm --pull=never --platform "${PLATFORM}" --network=none --read-only \
    --user 1000:1000 --cap-drop=ALL --security-opt=no-new-privileges \
    --tmpfs /tmp:rw,nosuid,nodev,size=67108864,mode=1777 \
    --entrypoint /bin/sh "${RUNTIME_TAG}" -c '
      set -e
      test "$(id -u)" = "1000"
      test -r /opt/axon/files.py && test -r /opt/axon/command.py
      python3 -c "import openpyxl, docx, pypdf, reportlab, PIL, matplotlib"
      java -version >/dev/null 2>&1
      node --version >/dev/null
    '
  docker run --rm --pull=never --platform "${PLATFORM}" --network=none --read-only \
    --user 1000:1000 --cap-drop=ALL --security-opt=no-new-privileges \
    --tmpfs /tmp:rw,nosuid,nodev,size=134217728,mode=1777 \
    --entrypoint /bin/sh "${SCANNER_TAG}" -c '
      set -e
      test "$(id -u)" = "1000"
      test -r /opt/axon-scanner/rules.yaml
      printf "x = input()\neval(x)\n" > /tmp/sample.py
      semgrep scan --config /opt/axon-scanner/rules.yaml --json --metrics=off --disable-version-check /tmp/sample.py >/dev/null
    '
  if [ "${WITH_BROWSER}" = true ]; then
    docker run --rm --pull=never --platform "${PLATFORM}" --network=none --read-only \
      --user 1000:1000 --cap-drop=ALL --security-opt=no-new-privileges \
      --tmpfs /tmp:rw,nosuid,nodev,size=134217728,mode=1777 \
      --entrypoint /bin/sh "${BROWSER_TAG}" -c '
        set -e
        test "$(id -u)" = "1000"
        command -v chrome-headless-shell >/dev/null
        test -r /opt/axon-browser/browser-container-bridge.py
      '
  fi
  info "沙盒与扫描探针自检通过。"
else
  info "3/5 已按 --skip-probes 跳过镜像探针自检。"
fi

# 4. 生成绑定当前精确镜像 ID 的清单并构建主应用镜像（不污染当前 Git 工作区文件）
STAGE_CONTEXT="$(mktemp -d)"
cleanup() { rm -rf -- "${STAGE_CONTEXT}"; }
trap cleanup EXIT

mkdir -p -- "${STAGE_CONTEXT}/release" "${STAGE_CONTEXT}/apps"
cp -- "${REPO_ROOT}/Dockerfile" "${REPO_ROOT}/.dockerignore" "${STAGE_CONTEXT}/"
cp -- "${REPO_ROOT}/release/product.json" "${STAGE_CONTEXT}/release/product.json"
BROWSER_BINDING_JSON=""
if [ "${WITH_BROWSER}" = true ]; then
  BROWSER_BINDING_JSON=",
      \"browser\": {
        \"image\": \"${BROWSER_TAG}\",
        \"imageId\": \"${BROWSER_ID}\"
      }"
fi
cat > "${STAGE_CONTEXT}/release/sandbox-image.json" <<JSON
{
  "schemaVersion": 2,
  "image": "${RUNTIME_TAG}",
  "platforms": {
    "${PLATFORM}": {
      "runtime": {
        "image": "${RUNTIME_TAG}",
        "imageId": "${RUNTIME_ID}"
      },
      "scanner": {
        "image": "${SCANNER_TAG}",
        "imageId": "${SCANNER_ID}"
      }${BROWSER_BINDING_JSON}
    }
  }
}
JSON

tar -C "${REPO_ROOT}/apps" \
  --exclude='axon/node_modules' \
  --exclude='axon/dist' \
  --exclude='axon/.local*' \
  --exclude='axon/.env*' \
  --exclude='axon/tests' \
  --exclude='axon/test-results' \
  --exclude='axon/playwright-report' \
  -cf - axon | tar -C "${STAGE_CONTEXT}/apps" -xf -

info "4/5 正在构建主应用镜像 ${APP_TAG} ..."
docker build --platform "${PLATFORM}" \
  --build-arg "NPM_REGISTRY=${NPM_REGISTRY}" \
  --build-arg "DEBIAN_MIRROR=${DEBIAN_MIRROR}" \
  -t "${APP_TAG}" \
  "${STAGE_CONTEXT}"

APP_ID="$(docker image inspect --format '{{.Id}}' "${APP_TAG}")"

# 5. 组装自包含离线交付包
BUNDLE_NAME="axon-${PRODUCT_VERSION}-${ARCH}"
BUNDLE_DIR="${OUT_ROOT}/${BUNDLE_NAME}"
rm -rf -- "${BUNDLE_DIR}"
mkdir -p -- "${BUNDLE_DIR}/images" "${BUNDLE_DIR}/config"

SAVE_IMAGES=("${APP_TAG}" "${RUNTIME_TAG}" "${SCANNER_TAG}")
if [ "${WITH_BROWSER}" = true ]; then
  SAVE_IMAGES+=("${BROWSER_TAG}")
fi
info "5/5 正在导出 ${#SAVE_IMAGES[@]} 个镜像至离线包（可能需要 1～3 分钟）..."
docker save "${SAVE_IMAGES[@]}" | gzip -c > "${BUNDLE_DIR}/images/axon-images-${ARCH}.tar.gz"

cp -- "${REPO_ROOT}/docker-compose.yml" "${BUNDLE_DIR}/docker-compose.yml"
cp -- "${REPO_ROOT}/deploy.sh" "${BUNDLE_DIR}/deploy.sh"
chmod 0755 "${BUNDLE_DIR}/deploy.sh"

sed "s|^AXON_IMAGE=.*|AXON_IMAGE=${APP_TAG}|" "${REPO_ROOT}/deploy/.env.example" > "${BUNDLE_DIR}/.env.example"
cp -- "${REPO_ROOT}/apps/axon/fixtures/seat-deployment.example.json" "${BUNDLE_DIR}/config/seats.example.json"
cp -- "${REPO_ROOT}/apps/axon/fixtures/seat-deployment.scenario.example.json" "${BUNDLE_DIR}/config/seats.scenario.example.json"

BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
IMAGES_SHA256="$(sha256_file "${BUNDLE_DIR}/images/axon-images-${ARCH}.tar.gz")"
MANIFEST_BROWSER_JSON=""
if [ "${WITH_BROWSER}" = true ]; then
  MANIFEST_BROWSER_JSON=",
    \"browser\": { \"image\": \"${BROWSER_TAG}\", \"imageId\": \"${BROWSER_ID}\" }"
fi
cat > "${BUNDLE_DIR}/release-manifest.json" <<JSON
{
  "product": "${PRODUCT_NAME}",
  "version": "${PRODUCT_VERSION}",
  "gitRevision": "${GIT_REVISION}",
  "platform": "${PLATFORM}",
  "builtAt": "${BUILT_AT}",
  "imagesArchive": {
    "file": "images/axon-images-${ARCH}.tar.gz",
    "sha256": "${IMAGES_SHA256}"
  },
  "images": {
    "app": { "image": "${APP_TAG}", "imageId": "${APP_ID}" },
    "runtime": { "image": "${RUNTIME_TAG}", "imageId": "${RUNTIME_ID}" },
    "scanner": { "image": "${SCANNER_TAG}", "imageId": "${SCANNER_ID}" }${MANIFEST_BROWSER_JSON}
  }
}
JSON

cp -- "${REPO_ROOT}/docs/deployment/offline-operations.md" "${BUNDLE_DIR}/运维操作手册.md"
python3 "${SCRIPT_DIR}/write-release-notes.py" "${BUNDLE_DIR}" "${SKIP_PROBES}"

if [ "${NO_ARCHIVE}" = false ]; then
  ARCHIVE_PATH="${OUT_ROOT}/${BUNDLE_NAME}.tar.gz"
  tar -czf "${ARCHIVE_PATH}" -C "${OUT_ROOT}" "${BUNDLE_NAME}"
  ARCHIVE_SHA="$(sha256_file "${ARCHIVE_PATH}")"
  printf '%s  %s\n' "${ARCHIVE_SHA}" "${BUNDLE_NAME}.tar.gz" > "${ARCHIVE_PATH}.sha256"
  info "离线交付包已生成：${ARCHIVE_PATH} (SHA256: ${ARCHIVE_SHA})"
else
  info "离线交付目录已生成：${BUNDLE_DIR}"
fi
