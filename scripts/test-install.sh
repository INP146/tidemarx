#!/bin/sh
# 安装测试：用本地构建的发布物，在干净的环境里走一遍用户会走的路（设计见 docs/install.md“开发环境 → 测试”）。
#
#   npm run test:install [-- --service] [-- --seed-tools] [-- --keep]
#
# 构建两个版本的发布物（当前版本 A 和补丁号加一的 B），然后以 env -i 的干净环境（PATH 只有系统目录，
# 没有开发环境的变量）依次：安装 A（--no-setup）→ status（没运行）→ password → 写 config.env → 启动 → 请求页面和
# /api/auth/session → 更新到 B（服务继续用 A；重启后用上 B，数据还在）→ 停止 → uninstall（数据留着）
# → 重新安装（输出不是终端，不进入 setup，只提示；数据接着用）→ uninstall --purge --yes（家目录没了）。
#
# --service：用后台服务（launchd / systemd 用户服务）代替前台 start，并验证更新后自动重启、网页上的更新怎么换到新版本。会真的注册服务，
#   而且用真实的 HOME（systemd 用户服务只认用户自己的 ~/.config），只在 CI 的一次性机器上用。
#   不加时输出里写明“跳过了后台服务”，不当成测过。
# --seed-tools：把开发环境里已经核对过哈希的 Node、uv、Python 先放进去，省掉下载（本机网络慢时用）。
#   这样就没测到下载运行时那一步，输出里同样写明。CI 上不用。
# --keep：成功后也保留工作目录（失败时总是保留）。
#
# 改了 runtime.env、家目录布局、安装或更新的代码、tidemarx 的命令时必须跑；发布前必须通过。

set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
service=0
seed=0
keep=0
for arg in "$@"; do
    case "${arg}" in
        --service) service=1 ;;
        --seed-tools) seed=1 ;;
        --keep) keep=1 ;;
        *)
            echo "不认识的参数：${arg}（可用 --service、--seed-tools、--keep）" >&2
            exit 2
            ;;
    esac
done

WORK="${TIDEMARX_TEST_DIR:-${ROOT}/.local/try/test-install}"
PORT="${TIDEMARX_TEST_PORT:-18787}"
if [ "${service}" = 1 ]; then
    H="${HOME}"
else
    H="${WORK}/home"
fi
TH="${H}/.tidemarx"
URL="http://127.0.0.1:${PORT}"

step() { printf '\n== %s\n' "$*"; }
fail() {
    printf '\n安装测试失败：%s\n工作目录留在 %s\n' "$*" "${WORK}" >&2
    exit 1
}

# 干净的环境：只有 HOME、SHELL（安装脚本按它选写 PATH 的配置文件）和系统 PATH。systemd 用户服务要的会话变量（CI 上由工作流设好）原样带过去。
u() {
    env -i HOME="${H}" SHELL=/bin/bash PATH=/usr/bin:/bin:/usr/sbin:/sbin \
        ${XDG_RUNTIME_DIR:+XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR}"} \
        ${DBUS_SESSION_BUS_ADDRESS:+DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS}"} \
        "$@"
}
tidemarx() { u "${TH}/bin/tidemarx" "$@"; }


server_pid=""
pkg_backup=""
cleanup() {
    [ -z "${server_pid}" ] || kill "${server_pid}" 2>/dev/null || true
    [ -z "${pkg_backup}" ] || { mv -f "${pkg_backup}/package.json" "${pkg_backup}/package-lock.json" "${ROOT}/"; }
}
trap cleanup EXIT INT TERM

# 等 status 的退出码变成期望值（0 在运行，3 没运行）。
wait_status() {
    _want="$1"
    _i=0
    while :; do
        _rc=0
        tidemarx status >"${WORK}/status.txt" 2>&1 || _rc=$?
        [ "${_rc}" = "${_want}" ] && grep -Eq "采集服务就绪|没有运行" "${WORK}/status.txt" && return 0
        _i=$((_i + 1))
        [ "${_i}" -lt 120 ] || {
            cat "${WORK}/status.txt" >&2
            fail "等了 60 秒，status 的退出码还不是 ${_want}"
        }
        sleep 0.5
    done
}

check_web() {
    _code="$(curl -s -o /dev/null -w '%{http_code}' "${URL}/")"
    [ "${_code}" = 200 ] || fail "GET / 返回 ${_code}"
    curl -fsS "${URL}/api/auth/session" | grep -q '"passwordSet":true' || fail "/api/auth/session 里没有 passwordSet:true（密码或数据库丢了）"
}

start_foreground() {
    # 要拿到服务本身的 PID：子 shell 直接 exec env，env 再 exec 启动器（启动器也 exec node），PID 一路不变。
    # 把 u 放到后台的话，$! 是子 shell 的 PID，杀掉它服务还在（这样失败过一次）。
    (exec env -i HOME="${H}" PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG="${LANG:-C.UTF-8}" "${TH}/bin/tidemarx" start) >>"${WORK}/server.log" 2>&1 &
    server_pid=$!
    wait_status 0
}

stop_foreground() {
    kill "${server_pid}"
    wait "${server_pid}" 2>/dev/null || true
    server_pid=""
    wait_status 3
}

rm -rf "${WORK}"
mkdir -p "${WORK}"
[ "${service}" = 0 ] || [ ! -e "${TH}" ] || fail "${TH} 已经存在。--service 用真实的 HOME，只在一次性机器上跑。"

# ---- 构建 A 和 B ----
version_a="$(node -p 'require(process.argv[1]).version' "${ROOT}/package.json")"
version_b="$(node -p 'const [a, b, c] = process.argv[1].split("-")[0].split("."); `${a}.${b}.${Number(c) + 1}`' "${version_a}")"
step "构建发布物 ${version_a} 和 ${version_b}"
(cd "${ROOT}" && npm run -s release -- build --allow-dirty --allow-unreleased) >"${WORK}/build-a.log" 2>&1 || {
    cat "${WORK}/build-a.log" >&2
    fail "构建 ${version_a} 失败"
}
mkdir -p "${WORK}/a" && cp "${ROOT}"/dist/release/* "${WORK}/a/"
# B 的版本号和发布时一样由 npm version 改（package.json 和锁文件），构建完原样放回。
pkg_backup="${WORK}/package.orig"
mkdir -p "${pkg_backup}"
cp "${ROOT}/package.json" "${ROOT}/package-lock.json" "${pkg_backup}/"
(cd "${ROOT}" && npm version "${version_b}" --no-git-tag-version --ignore-scripts) >/dev/null || fail "改不了版本号"
(cd "${ROOT}" && npm run -s release -- build --allow-dirty) >"${WORK}/build-b.log" 2>&1 || {
    cat "${WORK}/build-b.log" >&2
    fail "构建 ${version_b} 失败"
}
mv -f "${pkg_backup}/package.json" "${pkg_backup}/package-lock.json" "${ROOT}/"
pkg_backup=""
mkdir -p "${WORK}/b" && cp "${ROOT}"/dist/release/* "${WORK}/b/"

if [ "${seed}" = 1 ]; then
    mkdir -p "${TH}/tools"
    for d in "${ROOT}"/.dev/tools/node-v* "${ROOT}"/.dev/tools/uv-* "${ROOT}/.dev/tools/python"; do
        cp -R "${d}" "${TH}/tools/"
    done
fi

# ---- 安装 A ----
step "安装 ${version_a}"
# --no-setup：在开发者的终端里跑时，第一次安装会接着进入交互的 tidemarx setup，这里不要。
u sh "${WORK}/a/install.sh" --from-file "${WORK}/a/tidemarx-${version_a}.tar.gz" --no-setup || fail "安装 ${version_a} 失败"
[ "$(readlink "${TH}/current")" = "versions/${version_a}" ] || fail "current 没有指向 versions/${version_a}"
[ "$(readlink "${H}/.local/bin/tidemarx")" = "${TH}/bin/tidemarx" ] || fail "~/.local/bin/tidemarx 没有链接到家目录里的命令"
# 新开的终端（非登录）和 SSH 登录的 shell 都要能找到命令。
for flags in -ic -lic; do
    u bash "${flags}" 'command -v tidemarx' 2>/dev/null </dev/null | grep -qxF "${H}/.local/bin/tidemarx" || fail "bash ${flags} 里找不到 tidemarx 命令（PATH 没写好）"
done
rc=0
tidemarx status >/dev/null || rc=$?
[ "${rc}" = 3 ] || fail "刚装好时 status 的退出码应为 3（没运行），实际 ${rc}"

step "设置密码，写 config.env（端口 ${PORT}），启动"
echo "pass-for-install-test" | tidemarx password || fail "password 失败"
printf 'PORT=%s\n' "${PORT}" >"${TH}/config.env"
if [ "${service}" = 1 ]; then
    tidemarx service install || fail "service install 失败"
    wait_status 0
else
    start_foreground
fi
grep -Eq "^版本 +${version_a}\$" "${WORK}/status.txt" || fail "运行中的版本不是 ${version_a}"
check_web

# ---- 更新到 B ----
step "更新到 ${version_b}"
u sh "${WORK}/b/install.sh" --from-file "${WORK}/b/tidemarx-${version_b}.tar.gz" || fail "更新到 ${version_b} 失败"
[ "$(readlink "${TH}/current")" = "versions/${version_b}" ] || fail "current 没有换到 versions/${version_b}"
[ -d "${TH}/versions/${version_a}" ] || fail "上一个版本 ${version_a} 应该留着（回退用、服务可能还在用）"
if [ "${service}" = 1 ]; then
    # 安装脚本应该已经重启了后台服务
    wait_status 0
    if grep -q "正在运行的是" "${WORK}/status.txt"; then
        cat "${WORK}/status.txt" >&2
        fail "后台服务没有在更新后用上 ${version_b}"
    fi
else
    tidemarx status >"${WORK}/status.txt" || true
    grep -q "正在运行的是 ${version_a}，重启后才用上 ${version_b}" "${WORK}/status.txt" || fail "status 没有说明前台服务还在用 ${version_a}"
    stop_foreground
    start_foreground
fi
grep -Eq "^版本 +${version_b}\$" "${WORK}/status.txt" || fail "版本不是 ${version_b}"
check_web

# ---- 网页上的更新怎么换到新版本（src/server/updates.ts）：装的时候不重启，服务以非零状态退出，由后台服务拉起 ----
# 真的从网页触发要从 GitHub 下载，这里拆开验证两半：install.sh --no-restart 只切换 current、不碰正在运行的服务；
# 服务非正常退出后，launchd / systemd 把它拉起来，启动器按 current 用上新切换的版本（这里换回 A）。
if [ "${service}" = 1 ]; then
    step "不重启地换到 ${version_a}，服务退出后被拉起"
    u sh "${WORK}/a/install.sh" --from-file "${WORK}/a/tidemarx-${version_a}.tar.gz" --no-restart >"${WORK}/no-restart.txt" 2>&1 || {
        cat "${WORK}/no-restart.txt" >&2
        fail "--no-restart 安装 ${version_a} 失败"
    }
    [ "$(readlink "${TH}/current")" = "versions/${version_a}" ] || fail "--no-restart 没有切换 current"
    tidemarx status >"${WORK}/status.txt" || true
    grep -q "正在运行的是 ${version_b}，重启后才用上 ${version_a}" "${WORK}/status.txt" || {
        cat "${WORK}/status.txt" >&2
        fail "--no-restart 不该重启后台服务"
    }
    pkill -9 -f "${TH}/current/dist/server/cli.js start" || fail "找不到后台服务的进程"
    _i=0
    while :; do
        _rc=0
        tidemarx status >"${WORK}/status.txt" 2>&1 || _rc=$?
        if [ "${_rc}" = 0 ] && grep -Eq "^版本 +${version_a}\$" "${WORK}/status.txt" && ! grep -q "正在运行的是" "${WORK}/status.txt" && grep -q "采集服务就绪" "${WORK}/status.txt"; then
            break
        fi
        _i=$((_i + 1))
        [ "${_i}" -lt 120 ] || {
            cat "${WORK}/status.txt" >&2
            fail "后台服务退出后 60 秒内没有以 ${version_a} 被拉起"
        }
        sleep 0.5
    done
    check_web
fi

# ---- 停止、卸载、重新安装、彻底删除 ----
if [ "${service}" = 1 ]; then
    step "停止、再启动后台服务"
    tidemarx service stop || fail "service stop 失败"
    wait_status 3
    tidemarx status | grep -Eq "^后台服务 +已安装" || fail "service stop 不该卸掉后台服务"
    tidemarx service start || fail "service start 失败"
    wait_status 0
    check_web
fi

step "停止并卸载（数据留着）"
if [ "${service}" = 1 ]; then
    tidemarx service uninstall || fail "service uninstall 失败"
    wait_status 3
    tidemarx status | grep -Eq "^后台服务 +没有安装" || fail "卸掉服务后 status 仍说已安装"
else
    stop_foreground
fi
tidemarx uninstall || fail "uninstall 失败"
for gone in current versions bin tools cache run; do
    [ ! -e "${TH}/${gone}" ] || fail "uninstall 后 ${gone} 还在"
done
[ -f "${TH}/data/tidemarx.sqlite" ] || fail "uninstall 把数据库删了"
[ -f "${TH}/config.env" ] || fail "uninstall 把 config.env 删了"
[ ! -e "${H}/.local/bin/tidemarx" ] || fail "uninstall 后 ~/.local/bin/tidemarx 还在"

step "重新安装 ${version_b}（接着用原来的数据）"
# 输出不是终端：第一次安装（卸载后 current 没了）也不进入 setup，只提示下一步。
u sh "${WORK}/b/install.sh" --from-file "${WORK}/b/tidemarx-${version_b}.tar.gz" >"${WORK}/reinstall.txt" 2>&1 || {
    cat "${WORK}/reinstall.txt" >&2
    fail "重新安装失败"
}
grep -q "下一步：在终端里执行 tidemarx setup" "${WORK}/reinstall.txt" || fail "不在终端里安装时应该提示执行 tidemarx setup"
[ "$(grep -c "tidemarx 安装脚本添加" "${H}/.bashrc")" = 1 ] || fail "重新安装时重复往 .bashrc 里写了 PATH"
grep -q "当前终端还找不到 tidemarx 命令" "${WORK}/reinstall.txt" || fail "没有提示当前终端怎么用上 tidemarx 命令"
start_foreground
check_web
stop_foreground

step "uninstall --purge"
rc=0
tidemarx uninstall --purge </dev/null || rc=$?
[ "${rc}" = 1 ] || fail "不在终端里、没有 --yes 时 --purge 应该拒绝"
[ -f "${TH}/data/tidemarx.sqlite" ] || fail "被拒绝的 --purge 删了数据"
tidemarx uninstall --purge --yes || fail "uninstall --purge --yes 失败"
[ ! -e "${TH}" ] || fail "--purge 后家目录还在"

printf '\n安装测试通过（%s → %s）。\n' "${version_a}" "${version_b}"
[ "${service}" = 1 ] || echo "跳过了：后台服务（launchd / systemd），只在 CI 上用 --service 测。"
[ "${seed}" = 0 ] || echo "第一次安装没有下载 Node、uv、Python（--seed-tools 用了开发环境里的），卸载后重新安装那一步下载了。"
[ "${keep}" = 1 ] || rm -rf "${WORK}"
