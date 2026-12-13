#!/usr/bin/env bash
# ==============================================================================
# Axon 宿主机部署与运维入口脚本（非 root 容器 + 宿主机兄弟容器 DooD）
#
# 职责：仅负责宿主机目录准备、离线镜像导入、容器编排与停服挂载目录备份；
#       数据库初始化、密钥生成、席位对账、账号管理与数据迁移均调用镜像内置命令完成。
# ==============================================================================
set -euo pipefail

BASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
cd -- "${BASE_DIR}"

fail() { printf '错误：%s\n' "$*" >&2; exit 1; }
info() { printf '[axon] %s\n' "$*"; }

show_help() {
  cat <<'EOF'
Axon 容器化部署与运维脚本

用法：
  ./deploy.sh <命令> [参数...]

常用命令：
  up / deploy                 建目录、导入离线镜像、预检、幂等初始化席位与密钥、启动并验收
  init                        停服后显式初始化或核对预设席位
  upgrade [--migrate <目标>]  加载新镜像 -> 预检 -> 停服 -> 备份 ./data -> (可选迁移) -> 启动新版本
  backup                      停止服务容器后，将宿主机 ./data 保留 0600 权限打包备份至 ./backups/
  restore <备份包路径>        停止服务容器后，从备份包恢复 ./data（原目录自动移至暂存备份）
  account <子命令> [参数...]  调用镜像内置账号命令（支持 --password-stdin 非交互传密码）
  seats-check                 只读核对 ./config/seats.json 与当前数据库状态
  start / stop / restart      按配置启动 / 停止 / 重启服务
  down                        停止并移除容器（保留 ./data、./config 与 ./backups）
  status / logs               查看容器运行状态 / 实时日志
EOF
}

normalize_arch() {
  case "${1:-$(uname -m)}" in
    x86_64|amd64)  printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    *) fail "不支持的服务器 CPU 架构：${1:-$(uname -m)}（仅支持 x86_64/amd64 与 aarch64/arm64）" ;;
  esac
}

detect_file_gid() {
  local target="$1"
  if [ ! -e "${target}" ]; then
    printf '0'
    return 0
  fi
  stat -c '%g' "${target}" 2>/dev/null || stat -f '%g' "${target}" 2>/dev/null || printf '0'
}

read_env_value() {
  local file="$1" key="$2"
  [ -f "${file}" ] || return 0
  awk -F= -v k="${key}" '
    $0 ~ "^[[:space:]]*" k "=" {
      val = substr($0, index($0, "=") + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      gsub(/^["'\'']|["'\'']$/, "", val)
      print val
    }
  ' "${file}" | tail -n 1
}

compose_cmd() {
  if docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    fail "未检测到 docker compose，请先安装 Docker 与 Compose 插件。"
  fi
}

prepare_host_environment() {
  command -v docker >/dev/null 2>&1 || fail "未检测到 docker 命令，请先安装并启动 Docker。"
  HOST_ARCH="$(normalize_arch)"
  export HOST_ARCH

  [ -f "${BASE_DIR}/.env" ] || fail "缺少 ${BASE_DIR}/.env，请先复制模板（cp .env.example .env 或 cp deploy/.env.example .env）并按环境填写。"

  mkdir -p -- "${BASE_DIR}/config" "${BASE_DIR}/data" "${BASE_DIR}/backups"
  chmod 0700 "${BASE_DIR}/config" "${BASE_DIR}/backups" 2>/dev/null || true

  if [ ! -f "${BASE_DIR}/config/auth.env" ]; then
    (umask 077 && : > "${BASE_DIR}/config/auth.env")
  fi
  chmod 0600 "${BASE_DIR}/config/auth.env"

  if [ ! -f "${BASE_DIR}/config/seats.json" ]; then
    if [ -f "${BASE_DIR}/config/seats.example.json" ]; then
      cp -- "${BASE_DIR}/config/seats.example.json" "${BASE_DIR}/config/seats.json"
      info "未发现 config/seats.json，已复制默认模板 config/seats.example.json。"
    elif [ -f "${BASE_DIR}/apps/axon/fixtures/seat-deployment.example.json" ]; then
      cp -- "${BASE_DIR}/apps/axon/fixtures/seat-deployment.example.json" "${BASE_DIR}/config/seats.json"
      info "未发现 config/seats.json，已复制默认日常业务模板。"
    else
      fail "缺少 ${BASE_DIR}/config/seats.json 席位清单文件。"
    fi
  fi

  local exec_uid exec_gid
  exec_uid="$(read_env_value "${BASE_DIR}/.env" LAB_EXECUTION_UID)"
  exec_gid="$(read_env_value "${BASE_DIR}/.env" LAB_EXECUTION_GID)"
  exec_uid="${exec_uid:-1000}"
  exec_gid="${exec_gid:-1000}"

  if [ "$(id -u)" = "0" ]; then
    chown "${exec_uid}:${exec_gid}" "${BASE_DIR}/data" "${BASE_DIR}/config" "${BASE_DIR}/config/auth.env" "${BASE_DIR}/backups"
    [ -f "${BASE_DIR}/config/connector-keys.json" ] && chown "${exec_uid}:${exec_gid}" "${BASE_DIR}/config/connector-keys.json" || true
    [ -f "${BASE_DIR}/config/initial-credentials.json" ] && chown "${exec_uid}:${exec_gid}" "${BASE_DIR}/config/initial-credentials.json" || true
  fi

  PORT="$(read_env_value "${BASE_DIR}/.env" PORT)"
  PORT="${PORT:-4316}"
  LAB_LISTEN_BIND="$(read_env_value "${BASE_DIR}/.env" LAB_LISTEN_BIND)"
  LAB_LISTEN_BIND="${LAB_LISTEN_BIND:-127.0.0.1}"
  LAB_PUBLIC_ORIGIN="$(read_env_value "${BASE_DIR}/.env" LAB_PUBLIC_ORIGIN)"
  if [ -z "${LAB_PUBLIC_ORIGIN}" ]; then
    if [ "${LAB_LISTEN_BIND}" = "127.0.0.1" ]; then
      LAB_PUBLIC_ORIGIN="http://127.0.0.1:${PORT}"
    else
      fail "已设置对外绑定地址 LAB_LISTEN_BIND=${LAB_LISTEN_BIND}，请在 .env 中明确填写 LAB_PUBLIC_ORIGIN。"
    fi
  fi

  DOCKER_SOCK_PATH="${DOCKER_SOCK_PATH:-/var/run/docker.sock}"
  DOCKER_GID="$(detect_file_gid "${DOCKER_SOCK_PATH}")"
  DOCKER_API_VERSION="${DOCKER_API_VERSION:-$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null || true)}"
  LAB_HOST_DATA_DIR="$(cd -- "${BASE_DIR}/data" && pwd -P)"

  export PORT LAB_LISTEN_BIND LAB_PUBLIC_ORIGIN DOCKER_SOCK_PATH DOCKER_GID DOCKER_API_VERSION LAB_HOST_DATA_DIR
}

load_offline_images_if_present() {
  local img_dir="${BASE_DIR}/images" archive loaded=0
  [ -d "${img_dir}" ] || return 0
  for archive in "${img_dir}"/*.tar.gz "${img_dir}"/*.tgz "${img_dir}"/*.tar; do
    [ -f "${archive}" ] || continue
    info "正在从离线包导入镜像：${archive##*/} ..."
    case "${archive}" in
      *.tar.gz|*.tgz) gzip -dc -- "${archive}" | docker load ;;
      *.tar)          docker load -i "${archive}" ;;
    esac
    loaded=$((loaded + 1))
  done
  [ "${loaded}" -eq 0 ] || info "离线镜像导入完成（共 ${loaded} 个归档）。"
}

run_ops() {
  compose_cmd run --rm --no-deps -e LAB_PUBLIC_ORIGIN="${LAB_PUBLIC_ORIGIN}" axon \
    node --import tsx scripts/axon-ops.ts "$@"
}

# A failed query must never be mistaken for an absent service.
ensure_service_stopped() {
  local mode="$1" ids id running
  ids="$(compose_cmd ps -a -q axon)" || fail "无法查询服务状态。"
  if [ -n "${ids}" ] && [ "${mode}" = stop ]; then
    compose_cmd stop axon || fail "停服失败，已取消离线操作。"
  fi
  for id in ${ids}; do
    running="$(docker inspect --format '{{.State.Running}}' "${id}")" || fail "无法确认容器状态。"
    [ "${running}" = false ] || fail "服务仍在运行，请先执行 ./deploy.sh stop。"
  done
}

require_instance() {
  [ -s data/collaboration/collaboration.sqlite ] && [ ! -e data/.deployment-in-progress ] \
    || fail "实例尚未完成初始化，请先执行 ./deploy.sh up。"
  [ -s config/auth.env ] && [ -s config/connector-keys.json ] \
    || fail "已有实例缺少 auth.env 或 connector-keys.json，请从配套备份恢复原密钥。"
}

initialize_instance() {
  ensure_service_stopped check
  run_ops init --manifest /config/seats.json --data-dir /data --config-dir /config --service-stopped
}

backup_host_data() {
  mkdir -p -- "${BASE_DIR}/backups"
  chmod 0700 "${BASE_DIR}/backups" 2>/dev/null || true
  info "正在停止运行中的服务容器以确保 SQLite 数据完整落盘..."
  ensure_service_stopped stop

  local ts archive
  ts="$(date +%Y%m%d-%H%M%S)"
  archive="${BASE_DIR}/backups/data-${ts}.tar.gz"
  [ ! -e "${archive}" ] || fail "同名备份已存在，拒绝覆盖。"
  (umask 077 && tar -czpf "${archive}" data config/auth.env config/connector-keys.json)
  chmod 0600 "${archive}"
  info "数据目录已保留权限备份至：${archive}"
  LAST_BACKUP_ARCHIVE="${archive}"
}

verify_running_service() {
  command -v curl >/dev/null 2>&1 || {
    info "宿主机未安装 curl，跳过 HTTP 自动验收；请手动检查 http://127.0.0.1:${PORT}/api/health"
    return 0
  }
  local base="http://127.0.0.1:${PORT}"
  info "正在等待服务就绪 (${base}/api/health)..."
  # Docker can accept and reset a connection before Node starts listening.
  local attempt=0
  until curl -fs --noproxy "*" --max-time 5 "${base}/api/health" >/dev/null; do
    [ "${attempt}" -lt 20 ] || fail "服务健康检查未通过，请执行 ./deploy.sh logs 查看容器日志。"
    attempt=$((attempt + 1))
    sleep 1
  done
  curl -fsS --noproxy "*" --max-time 5 -H "Host: $(printf '%s' "${LAB_PUBLIC_ORIGIN}" | sed -E 's#^[a-z]+://##')" "${base}/api/auth/session" >/dev/null \
    || fail "登录会话接口检查未通过，请执行 ./deploy.sh logs 核对配置。"
}

cmd="${1:-}"
[ -n "${cmd}" ] || { show_help; exit 1; }
shift

case "${cmd}" in
  -h|--help|help)
    show_help
    ;;
  init)
    prepare_host_environment
    initialize_instance
    ;;
  up|deploy)
    prepare_host_environment
    load_offline_images_if_present
    info "正在执行环境与沙盒挂载预检..."
    run_ops preflight --allow-auth-env >/dev/null
    if [ ! -e data/collaboration/collaboration.sqlite ] || [ -e data/.deployment-in-progress ]; then
      initialize_instance
    fi
    require_instance
    info "正在启动 Axon 服务容器..."
    compose_cmd up -d axon
    verify_running_service
    info "部署完成：监听端口 ${PORT} | 外部访问地址 ${LAB_PUBLIC_ORIGIN}"
    if [ -f "${BASE_DIR}/config/initial-credentials.json" ]; then
      info "首次生成的账号初始密码位于：${BASE_DIR}/config/initial-credentials.json（权限 0600，交付后请妥善转移销毁）。"
    fi
    info "提示：首次使用请以独立管理员账号登录网页「设置 → 模型管理」配置模型平台与 API Key。"
    ;;
  backup)
    prepare_host_environment
    require_instance
    backup_host_data
    ;;
  upgrade)
    migrate_target=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --migrate)
          [ $# -ge 2 ] || fail "--migrate 需要指定迁移目标"
          migrate_target="$2"
          shift 2
          ;;
        *)
          fail "upgrade 未知参数：$1"
          ;;
      esac
    done
    prepare_host_environment
    load_offline_images_if_present
    info "正在对新版本镜像执行启动前预检..."
    run_ops preflight --allow-auth-env >/dev/null
    require_instance
    backup_host_data
    if [ -n "${migrate_target}" ]; then
      ts="$(date +%Y%m%d-%H%M%S)"
      info "正在执行离线数据迁移（${migrate_target}）..."
      run_ops migrate "${migrate_target}" --data-dir /data --backup-dir "/backups/migrate-${migrate_target}-${ts}" --apply --service-stopped
    fi
    require_instance
    info "正在启动升级后的服务容器..."
    compose_cmd up -d axon
    verify_running_service
    info "升级完成。升级前备份位于：${LAST_BACKUP_ARCHIVE}"
    ;;
  restore)
    [ $# -eq 1 ] || fail "用法：./deploy.sh restore <备份包.tar.gz>"
    archive="$1"
    [ -f "${archive}" ] || fail "备份包不存在：${archive}"
    prepare_host_environment
    ensure_service_stopped stop
    stash="$(mktemp -d "${BASE_DIR}/backups/pre-restore-XXXXXXXX")"
    mkdir -m 0700 "${stash}/incoming"
    tar -xzpf "${archive}" -C "${stash}/incoming"
    incoming="${stash}/incoming"
    if [ -d "${incoming}/data" ]; then
      [ -s "${incoming}/config/auth.env" ] && [ -s "${incoming}/config/connector-keys.json" ] || fail "备份缺少配套密钥。"
      restored="${incoming}/data"
    else
      [ -s config/auth.env ] && [ -s config/connector-keys.json ] || fail "旧备份需要原实例密钥。"
      restored="${incoming}"
    fi
    [ -s "${restored}/collaboration/collaboration.sqlite" ] || fail "备份缺少数据库。"
    compose_cmd rm -f axon
    mv data "${stash}/data"
    if [ "${restored}" != "${incoming}" ]; then
      for key in auth.env connector-keys.json; do
        if [ -e "config/${key}" ]; then mv "config/${key}" "${stash}/${key}"; fi
        mv "${incoming}/config/${key}" "config/${key}"
      done
    fi
    mv "${restored}" data
    info "备份已恢复，原现场位于 ${stash}。核对 .env 镜像版本后执行 ./deploy.sh start。"
    ;;
  account)
    [ $# -gt 0 ] || fail "请指定账号子命令。"
    subcmd="$1"
    shift
    prepare_host_environment
    ensure_service_stopped check
    require_instance
    run_args=(run --rm --no-deps)
    if [ ! -t 0 ] || [[ " $* " == *" --password-stdin "* ]]; then run_args+=(-T); fi
    compose_cmd "${run_args[@]}" axon node --import tsx scripts/axon-ops.ts account "${subcmd}" \
      --data-dir /data --auth-env /config/auth.env "$@" --service-stopped
    ;;
  seats-check)
    prepare_host_environment
    run_ops seats-check --manifest /config/seats.json --data-dir /data "$@"
    ;;
  start)
    prepare_host_environment
    require_instance
    run_ops preflight --allow-auth-env >/dev/null
    compose_cmd up -d axon
    verify_running_service
    ;;
  stop)
    prepare_host_environment
    compose_cmd stop axon
    ;;
  restart)
    prepare_host_environment
    compose_cmd restart axon
    ;;
  down)
    prepare_host_environment
    compose_cmd down
    ;;
  status)
    prepare_host_environment
    compose_cmd ps
    ;;
  logs)
    prepare_host_environment
    compose_cmd logs -f "$@" axon
    ;;
  *)
    fail "未知命令：${cmd}（运行 ./deploy.sh --help 查看帮助）"
    ;;
esac
