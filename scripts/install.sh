#!/bin/sh
# tidemarx 的安装脚本，也用来更新（tidemarx update 下载最新版的这个脚本再运行）。设计见 docs/install.md。
#
#   curl -fsSL https://github.com/<仓库>/releases/latest/download/install.sh | sh
#   sh install.sh [--version X.Y.Z] [--from-file <tidemarx-X.Y.Z.tar.gz>] [--no-link] [--no-setup] [--no-restart]
#
# - 装到 TIDEMARX_HOME（没设时 ~/.tidemarx），不需要 root，不碰系统里已有的 Node、Python、uv。
# - 下载发布物和 SHA256SUMS，核对后解开到 versions/<版本>/，再用发布物自带的 scripts/runtime.sh
#   按它的 runtime.env 准备固定版本的 Node、uv（同样核对哈希），装依赖，最后原子地切换 current。
# - --from-file 装本地构建的发布物（同目录下要有 SHA256SUMS），安装测试用。
# - 第一次安装完成、并且是在终端里装的，接着运行 tidemarx setup（设密码、装成后台服务、打开网页）。
#   curl | sh 时标准输入是管道，setup 从 /dev/tty 读。--no-setup 不运行它；更新时也不运行。
# - 更新时装成了后台服务的会重启它。--no-restart 不重启：网页上的更新是服务自己运行这个脚本的，
#   重启命令会连脚本一起停掉（macOS 的 bootout），所以由服务装完后自己退出、被后台服务拉起（src/server/updates.ts）。
#   这个参数是对外的约定：以后的版本都要认它（旧版本的服务会用新版本的这个脚本）。
# - 输出：终端里分步显示、带等待动画和颜色；不是终端（CI、被 tidemarx update 以外的程序调用并重定向）或设了 NO_COLOR
#   时是纯文字。每步的详细输出写进临时日志，失败时显示最后几十行。
# - 只用 POSIX sh 和 curl、tar、uname、shasum 或 sha256sum：这时机器上可能还没有 Node。
#
# 这个文件里的 @VERSION@、@REPOSITORY@ 由 scripts/release.ts 的 build 在发布时填上；仓库里的原文件不能直接用来安装。

set -eu
umask 077

TIDEMARX_VERSION="@VERSION@"
TIDEMARX_REPOSITORY="@REPOSITORY@"

# ---- 输出 ----
is_tty=0
[ -t 1 ] && is_tty=1
c_ok="" c_err="" c_warn="" c_dim="" c_bold="" c_off=""
if [ "$is_tty" = 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then
    c_ok="$(printf '\033[32m')" c_err="$(printf '\033[31m')" c_warn="$(printf '\033[33m')"
    c_dim="$(printf '\033[2m')" c_bold="$(printf '\033[1m')" c_off="$(printf '\033[0m')"
fi
say() { printf '%s\n' "$*"; }
note() { printf '  %s!%s %s\n' "$c_warn" "$c_off" "$*"; }
step_done() { printf '  %s✓%s %s\n' "$c_ok" "$c_off" "$*"; }
die() {
    printf '\n  %s✗ tidemarx 没有装好：%s%s\n' "$c_err" "$*" "$c_off" >&2
    exit 1
}

banner() {
    cat <<'ART'

████████╗██╗██████╗ ███████╗███╗   ███╗ █████╗ ██████╗ ██╗  ██╗
╚══██╔══╝██║██╔══██╗██╔════╝████╗ ████║██╔══██╗██╔══██╗╚██╗██╔╝
   ██║   ██║██║  ██║█████╗  ██╔████╔██║███████║██████╔╝ ╚███╔╝
   ██║   ██║██║  ██║██╔══╝  ██║╚██╔╝██║██╔══██║██╔══██╗ ██╔██╗
   ██║   ██║██████╔╝███████╗██║ ╚═╝ ██║██║  ██║██║  ██║██╔╝ ██╗
   ╚═╝   ╚═╝╚═════╝ ╚══════╝╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝

ART
}

# 执行一步：step 说明 命令…。终端里显示等待动画，做完换成 ✓ 和用时；输出写进日志，失败时显示最后几十行再退出。
step() {
    _label="$1"
    shift
    _log="$tmp/step.log"
    _t0="$(date +%s)"
    _rc=0
    if [ "$is_tty" = 1 ]; then
        "$@" >"$_log" 2>&1 &
        _pid=$!
        _i=0
        while kill -0 "$_pid" 2>/dev/null; do
            case $((_i % 10)) in
                0) _f='⠋' ;; 1) _f='⠙' ;; 2) _f='⠹' ;; 3) _f='⠸' ;; 4) _f='⠼' ;;
                5) _f='⠴' ;; 6) _f='⠦' ;; 7) _f='⠧' ;; 8) _f='⠇' ;; *) _f='⠏' ;;
            esac
            printf '\r  %s%s%s %s' "$c_dim" "$_f" "$c_off" "$_label"
            sleep 0.1
            _i=$((_i + 1))
        done
        wait "$_pid" || _rc=$?
        printf '\r\033[K'
    else
        "$@" >"$_log" 2>&1 || _rc=$?
    fi
    _secs=$(($(date +%s) - _t0))
    if [ "$_rc" = 0 ]; then
        if [ "$_secs" -ge 2 ]; then step_done "${_label} ${c_dim}${_secs}s${c_off}"; else step_done "$_label"; fi
        return 0
    fi
    printf '  %s✗%s %s\n' "$c_err" "$c_off" "$_label" >&2
    if [ -s "$_log" ]; then
        printf '%s' "$c_dim" >&2
        tail -n 30 "$_log" | sed 's/^/    /' >&2
        printf '%s' "$c_off" >&2
    fi
    die "${_label}失败"
}

version="$TIDEMARX_VERSION"
from_file=""
link=1
run_setup=1
restart_service=1
while [ $# -gt 0 ]; do
    case "$1" in
        --version)
            [ $# -ge 2 ] || die "--version 后面要跟版本号"
            version="$2"
            shift 2
            ;;
        --from-file)
            [ $# -ge 2 ] || die "--from-file 后面要跟发布物的路径"
            from_file="$2"
            shift 2
            ;;
        --no-link)
            link=0
            shift
            ;;
        --no-setup)
            run_setup=0
            shift
            ;;
        --no-restart)
            restart_service=0
            shift
            ;;
        *) die "不认识的参数：$1" ;;
    esac
done

case "$(uname -s)" in
    Darwin | Linux) ;;
    *) die "只支持 macOS 和 Linux（现在是 $(uname -s)）。" ;;
esac
for tool in curl tar uname; do
    command -v "$tool" >/dev/null 2>&1 || die "需要 ${tool}。"
done
[ "$(id -u)" != 0 ] || note "正在以 root 运行。tidemarx 不需要 root，通常应该以平时的用户身份安装。"

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

home="${TIDEMARX_HOME:-$HOME/.tidemarx}"
case "$home" in
    /*) ;;
    *) home="$PWD/$home" ;;
esac
mkdir -p "$home"
chmod 700 "$home"
mkdir -p "$home/versions" "$home/tools" "$home/cache" "$home/bin"

tmp="$(mktemp -d "$home/cache/.install.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
trap 'rm -rf "$tmp"; exit 130' INT TERM

fetch() { # url 目标文件
    curl -fL --retry 3 --proto '=https' --tlsv1.2 -sS -o "$2" "$1" || {
        echo "下载失败：$1"
        return 1
    }
}

# ---- 1. 取得发布物并核对 ----
if [ -n "$from_file" ]; then
    [ -f "$from_file" ] || die "没有这个文件：$from_file"
    name="$(basename "$from_file")"
    version="${name#tidemarx-}"
    version="${version%.tar.gz}"
    [ -f "$(dirname "$from_file")/SHA256SUMS" ] || die "$(dirname "$from_file") 下没有 SHA256SUMS"
else
    case "$version" in
        @*) die "这份安装脚本没有填上版本（是仓库里的原文件），请从 Release 下载，或者用 --from-file。" ;;
    esac
    name="tidemarx-$version.tar.gz"
fi

previous="$(readlink "$home/current" 2>/dev/null || true)"
[ "$is_tty" = 1 ] && banner
if [ -z "$previous" ]; then
    say "  ${c_bold}安装 tidemarx ${version}${c_off} ${c_dim}到 ${home}${c_off}"
elif [ "$previous" = "versions/$version" ]; then
    say "  ${c_bold}重新安装 tidemarx ${version}${c_off} ${c_dim}（${home}）${c_off}"
else
    say "  ${c_bold}更新 tidemarx：${previous#versions/} → ${version}${c_off} ${c_dim}（${home}）${c_off}"
fi
say ""

if [ -n "$from_file" ]; then
    step "复制本地的发布物 $name" cp "$from_file" "$(dirname "$from_file")/SHA256SUMS" "$tmp/"
else
    base="https://github.com/$TIDEMARX_REPOSITORY/releases/download/v$version"
    download() { fetch "$base/$name" "$tmp/$name" && fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS"; }
    step "下载发布物 $name" download
fi
expected="$(grep "  $name\$" "$tmp/SHA256SUMS" | cut -d' ' -f1 || true)"
[ -n "$expected" ] || die "SHA256SUMS 里没有 $name"
[ "$(sha256_of "$tmp/$name")" = "$expected" ] || die "$name 的哈希和 SHA256SUMS 对不上，下载的文件可能不完整或被改过。"
step_done "核对 SHA-256"

# ---- 2. 解开到 versions/<版本>/ ----
# 依赖装在最终位置（venv 里写的是绝对路径），装完才写 .complete；没写完的目录下次重装时删掉。
dest="$home/versions/$version"
if [ -f "$dest/.complete" ]; then
    step_done "${version} 已经装过，只重新生成命令和链接"
else
    rm -rf "$dest"
    mkdir -p "$tmp/x"
    # -m：不还原条目里的时间（发布物为了可复现，目录不带时间），用解开时的时间。
    step "解开发布物" tar -xzmf "$tmp/$name" -C "$tmp/x"
    [ -f "$tmp/x/tidemarx-$version/release.json" ] || die "$name 里没有 tidemarx-$version/release.json，不是 tidemarx 的发布物。"
    mv "$tmp/x/tidemarx-$version" "$dest"

    # ---- 3. 固定版本的 Node、uv（版本和哈希来自这个发布物的 runtime.env）----
    RT_MANIFEST="$dest/runtime.env"
    RT_TOOLS="$home/tools"
    . "$dest/scripts/runtime.sh"
    step "准备 Node $(rt_get NODE_VERSION)" rt_install_node
    step "准备 uv $(rt_get UV_VERSION)" rt_install_uv
    node_dir="$(rt_node_dir)"
    uv_dir="$(rt_uv_dir)"

    # ---- 4. 运行时依赖：npm 包按锁文件、不跑安装脚本（package.json 的 allowScripts）；Python 由 uv 下载到家目录 ----
    # 函数体是子 shell：不在终端里时 step 直接在当前 shell 里执行，cd 不能带出来。
    npm_deps() (
        cd "$dest" &&
            PATH="$node_dir/bin:$PATH" npm_config_cache="$home/cache/npm" npm_config_update_notifier=false \
                npm ci --omit=dev --no-fund --no-audit --loglevel=error
    )
    python_deps() (
        cd "$dest/collector" &&
            UV_PYTHON_INSTALL_DIR="$home/tools/python" UV_CACHE_DIR="$home/cache/uv" UV_PYTHON_PREFERENCE=only-managed \
                "$uv_dir/uv" sync --frozen --no-dev --quiet
    )
    step "安装网页服务的依赖（npm ci）" npm_deps
    step "安装 Python $(cat "$dest/collector/.python-version") 和采集服务的依赖（uv sync）" python_deps
    touch "$dest/.complete"
fi

# ---- 5. 家目录里的命令：固定家目录，用 current 的 runtime.env 指定的 Node 运行 ----
quoted_home="$(printf '%s' "$home" | sed "s/'/'\\\\''/g")"
cat >"$tmp/tidemarx" <<EOF
#!/bin/sh
# tidemarx 的命令。由安装脚本生成，重新安装或更新时会覆盖，不要手改。
TIDEMARX_HOME='$quoted_home'
export TIDEMARX_HOME
_code="\$TIDEMARX_HOME/current"
_node="\$(RT_MANIFEST="\$_code/runtime.env" RT_TOOLS="\$TIDEMARX_HOME/tools" sh -c '. "\$0" && rt_node_dir' "\$_code/scripts/runtime.sh")" || exit 1
NODE_ENV=production
export NODE_ENV
exec "\$_node/bin/node" "\$_code/dist/server/cli.js" "\$@"
EOF
chmod 755 "$tmp/tidemarx"
mv -f "$tmp/tidemarx" "$home/bin/tidemarx"

# ---- 6. 切换 current：先建新链接再改名覆盖，改名是原子的（mv 碰到指向目录的链接会搬进目录里，所以用 Node 的 rename）----
# previous 在开头读过（current 原来指向哪个版本）。
if [ "$previous" != "versions/$version" ]; then
    rm -f "$home/current.new"
    ln -s "versions/$version" "$home/current.new"
    RT_MANIFEST="$dest/runtime.env"
    RT_TOOLS="$home/tools"
    . "$dest/scripts/runtime.sh"
    "$(rt_node_dir)/bin/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$home/current.new" "$home/current"
fi
step_done "切换到 ${version}"

# ---- 7. 只留当前和上一个版本（回退用）、正在运行的服务用的版本，以及它们用到的 Node、uv ----
# 服务按真实路径加载代码，current 换了它还在用原来的目录；删了它，页面和 worker 都会坏掉（连续更新两次而不重启时）。
# 经控制 socket 问它的代码目录（src/server/commands/control.ts）；回答了却说不出来（更早的版本），就这次不清理。
keep_versions="versions/$version"
[ -n "$previous" ] && keep_versions="$keep_versions $previous"
RT_MANIFEST="$dest/runtime.env"
RT_TOOLS="$home/tools"
. "$dest/scripts/runtime.sh"
running_root="$("$(rt_node_dir)/bin/node" -e '
const req = require("node:http").get({ socketPath: process.argv[1], path: "/status", timeout: 3000 }, (res) => {
  let body = "";
  res.on("data", (c) => (body += c));
  res.on("end", () => {
    let root;
    try { root = JSON.parse(body).codeRoot; } catch {}
    process.stdout.write(typeof root === "string" ? root : "?");
  });
});
req.on("error", () => {});
req.on("timeout", () => req.destroy());
' "$home/run/server.sock" 2>/dev/null || true)"
prune=1
case "$running_root" in
    "") ;;
    "?") prune=0 ;;
    *) [ -d "$home/versions/$(basename "$running_root")" ] && keep_versions="$keep_versions versions/$(basename "$running_root")" ;;
esac
keep_tools=""
for v in $keep_versions; do
    RT_MANIFEST="$home/$v/runtime.env"
    RT_TOOLS="$home/tools"
    if [ -f "$RT_MANIFEST" ]; then
        . "$home/$v/scripts/runtime.sh"
        keep_tools="$keep_tools $(rt_node_dir) $(rt_uv_dir)"
    fi
done
for d in "$home"/versions/*; do
    [ "$prune" = 1 ] && [ -e "$d" ] || continue
    case " $keep_versions " in *" versions/$(basename "$d") "*) ;; *) rm -rf "$d" ;; esac
done
for d in "$home"/tools/node-v* "$home"/tools/uv-*; do
    [ "$prune" = 1 ] && [ -e "$d" ] || continue
    case " $keep_tools " in *" $d "*) ;; *) rm -rf "$d" ;; esac
done

# ---- 8. 把命令链接进 ~/.local/bin，它不在 PATH 里时写进 shell 的配置 ----
# 脚本改不了调用它的那个 shell 的 PATH，所以当前终端要用户自己执行一次 export（path_hint，放在全部输出的最后，免得被 setup 刷上去）。
path_marker="# tidemarx 安装脚本添加：把 ~/.local/bin 放进 PATH"
path_missing=0
path_hint() {
    [ "$path_missing" = 1 ] || return 0
    say ""
    note "当前终端还找不到 tidemarx 命令，先执行一次（或者重新登录）："
    say "    ${c_bold}export PATH=\"\$HOME/.local/bin:\$PATH\"${c_off}"
}
# 往一个配置文件末尾加上 PATH；已经加过就不动。写不了时返回非零。
add_path_to() { # 文件 语法（sh 或 fish）
    grep -qF "$path_marker" "$1" 2>/dev/null && return 0
    if [ "$2" = fish ]; then
        _line='contains -- "$HOME/.local/bin" $PATH; or set -gx PATH "$HOME/.local/bin" $PATH'
    else
        _line='case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac'
    fi
    mkdir -p "$(dirname "$1")" 2>/dev/null || return 1
    (printf '\n%s\n%s\n' "$path_marker" "$_line" >>"$1") 2>/dev/null || return 1
    step_done "把 ~/.local/bin 加进 PATH ${c_dim}${1}${c_off}"
}
# 按登录 shell 选配置文件。bash 的登录 shell（SSH）和非登录 shell（桌面终端）读不同的文件，两个都写；
# 登录时只读 .bash_profile、.bash_login、.profile 里第一个存在的，不能新建排在前面的，否则原来的就不读了。
persist_path() {
    case "$(basename "${SHELL:-sh}")" in
        zsh) add_path_to "${ZDOTDIR:-$HOME}/.zshrc" sh ;;
        fish) add_path_to "${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/tidemarx.fish" fish ;;
        bash)
            _login="$HOME/.profile"
            for _f in "$HOME/.bash_profile" "$HOME/.bash_login"; do
                [ -f "$_f" ] && _login="$_f" && break
            done
            add_path_to "$HOME/.bashrc" sh && add_path_to "$_login" sh
            ;;
        *) add_path_to "$HOME/.profile" sh ;;
    esac
}
if [ "$link" = 1 ]; then
    mkdir -p "$HOME/.local/bin"
    target="$HOME/.local/bin/tidemarx"
    if [ -e "$target" ] && [ "$(readlink "$target" 2>/dev/null || true)" != "$home/bin/tidemarx" ]; then
        note "$target 已经存在，而且不是这次安装的，没有覆盖。可以直接用 $home/bin/tidemarx。"
    else
        ln -sfn "$home/bin/tidemarx" "$target"
        step_done "链接命令 ${c_dim}${target}${c_off}"
        case ":$PATH:" in
            *":$HOME/.local/bin:"*) ;;
            *)
                path_missing=1
                # 后台服务自己运行这个脚本更新时（网页上的更新），PATH 是服务的，不代表用户的终端，不改配置。
                if [ -z "$previous" ] || [ "$is_tty" = 1 ]; then
                    persist_path || note "没能写进 shell 的配置文件，请自己把 ~/.local/bin 加进 PATH，或者直接用 $home/bin/tidemarx。"
                fi
                ;;
        esac
    fi
fi

# ---- 9. 装成了后台服务的，重启它用上新版本（没装就什么也不做）----
service_restarted=0
if [ "$restart_service" = 1 ] && [ -n "$running_root" ] && [ "$(basename "$running_root")" != "$version" ]; then
    if "$home/bin/tidemarx" service restart --if-installed >"$tmp/service.log" 2>&1; then
        grep -q "后台服务" "$tmp/service.log" && service_restarted=1
    else
        note "重启后台服务没有成功，可以稍后执行 tidemarx service restart："
        cat "$tmp/service.log" >&2
    fi
fi

say ""
if [ -n "$previous" ] && [ "$previous" != "versions/$version" ]; then
    say "  ${c_ok}${c_bold}已更新到 tidemarx ${version}。${c_off}"
    if [ "$service_restarted" = 1 ]; then
        say "  后台服务已重启，用上了 ${version}。"
    elif [ -n "$running_root" ]; then
        say "  正在运行的服务还是更新前的版本，重启后才用上 ${version}。"
    fi
    path_hint
    exit 0
fi

say "  ${c_ok}${c_bold}tidemarx ${version} 装好了。${c_off}"

# ---- 10. 第一次安装：在终端里就接着设置（密码、后台服务、打开网页）----
# curl | sh 时标准输入是管道，所以从 /dev/tty 读；打不开 /dev/tty（CI、没有终端）或者输出不是终端时不运行。
if [ "$run_setup" = 1 ] && [ "$is_tty" = 1 ] && (exec </dev/tty) 2>/dev/null; then
    say ""
    if ! "$home/bin/tidemarx" setup </dev/tty; then
        say ""
        say "  之后可以再执行 tidemarx setup 完成设置。"
    fi
else
    say ""
    say "  下一步：在终端里执行 ${c_bold}tidemarx setup${c_off}，设置登录密码、装成后台服务并打开网页。"
    say "  ${c_dim}也可以分别执行 tidemarx password、tidemarx service install（或 tidemarx start 在前台运行）。${c_off}"
fi
path_hint
