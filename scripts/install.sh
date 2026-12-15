#!/bin/sh
# x-follower 的安装脚本，也用来更新（x-follower update 下载最新版的这个脚本再运行）。设计见 docs/install.md。
#
#   curl -fsSL https://github.com/<仓库>/releases/latest/download/install.sh | sh
#   sh install.sh [--version X.Y.Z] [--from-file <x-follower-X.Y.Z.tar.gz>] [--no-link]
#
# - 装到 X_FOLLOWER_HOME（没设时 ~/.x-follower），不需要 root，不碰系统里已有的 Node、Python、uv。
# - 下载发布物和 SHA256SUMS，核对后解开到 versions/<版本>/，再用发布物自带的 scripts/runtime.sh
#   按它的 runtime.env 准备固定版本的 Node、uv（同样核对哈希），装依赖，最后原子地切换 current。
# - --from-file 装本地构建的发布物（同目录下要有 SHA256SUMS），安装测试用。
# - 只用 POSIX sh 和 curl、tar、uname、shasum 或 sha256sum：这时机器上可能还没有 Node。
#
# 这个文件里的 @VERSION@、@REPOSITORY@ 由 scripts/release.ts 的 build 在发布时填上；仓库里的原文件不能直接用来安装。

set -eu
umask 077

XF_VERSION="@VERSION@"
XF_REPOSITORY="@REPOSITORY@"

say() { printf '%s\n' "$*"; }
die() {
    printf 'x-follower 没有装好：%s\n' "$*" >&2
    exit 1
}

version="$XF_VERSION"
from_file=""
link=1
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
[ "$(id -u)" != 0 ] || say "提示：正在以 root 运行。x-follower 不需要 root，通常应该以平时的用户身份安装。"

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

home="${X_FOLLOWER_HOME:-$HOME/.x-follower}"
case "$home" in
    /*) ;;
    *) home="$PWD/$home" ;;
esac
mkdir -p "$home"
chmod 700 "$home"
mkdir -p "$home/versions" "$home/tools" "$home/cache" "$home/bin"

tmp="$(mktemp -d "$home/cache/.install.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

# ---- 1. 取得发布物并核对 ----
if [ -n "$from_file" ]; then
    [ -f "$from_file" ] || die "没有这个文件：$from_file"
    name="$(basename "$from_file")"
    version="${name#x-follower-}"
    version="${version%.tar.gz}"
    cp "$from_file" "$tmp/$name"
    cp "$(dirname "$from_file")/SHA256SUMS" "$tmp/SHA256SUMS" || die "$(dirname "$from_file") 下没有 SHA256SUMS"
else
    case "$version" in
        @*) die "这份安装脚本没有填上版本（是仓库里的原文件），请从 Release 下载，或者用 --from-file。" ;;
    esac
    name="x-follower-$version.tar.gz"
    base="https://github.com/$XF_REPOSITORY/releases/download/v$version"
    say "下载 x-follower $version …"
    curl -fL --retry 3 --proto '=https' --tlsv1.2 -sS -o "$tmp/$name" "$base/$name" || die "下载失败：$base/$name"
    curl -fL --retry 3 --proto '=https' --tlsv1.2 -sS -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || die "下载失败：$base/SHA256SUMS"
fi
expected="$(grep "  $name\$" "$tmp/SHA256SUMS" | cut -d' ' -f1 || true)"
[ -n "$expected" ] || die "SHA256SUMS 里没有 $name"
[ "$(sha256_of "$tmp/$name")" = "$expected" ] || die "$name 的哈希和 SHA256SUMS 对不上，下载的文件可能不完整或被改过。"

# ---- 2. 解开到 versions/<版本>/ ----
# 依赖装在最终位置（venv 里写的是绝对路径），装完才写 .complete；没写完的目录下次重装时删掉。
dest="$home/versions/$version"
if [ -f "$dest/.complete" ]; then
    say "$version 已经装过，只重新生成命令和链接。"
else
    rm -rf "$dest"
    mkdir -p "$tmp/x"
    # -m：不还原条目里的时间（发布物为了可复现，目录不带时间），用解开时的时间。
    tar -xzmf "$tmp/$name" -C "$tmp/x"
    [ -f "$tmp/x/x-follower-$version/release.json" ] || die "$name 里没有 x-follower-$version/release.json，不是 x-follower 的发布物。"
    mv "$tmp/x/x-follower-$version" "$dest"

    # ---- 3. 固定版本的 Node、uv（版本和哈希来自这个发布物的 runtime.env）----
    RT_MANIFEST="$dest/runtime.env"
    RT_TOOLS="$home/tools"
    . "$dest/scripts/runtime.sh"
    rt_install_node
    rt_install_uv
    node_dir="$(rt_node_dir)"
    uv_dir="$(rt_uv_dir)"

    # ---- 4. 运行时依赖：npm 包按锁文件、不跑安装脚本（package.json 的 allowScripts）；Python 由 uv 下载到家目录 ----
    say "安装依赖 …"
    (
        cd "$dest"
        PATH="$node_dir/bin:$PATH" npm_config_cache="$home/cache/npm" npm_config_update_notifier=false \
            npm ci --omit=dev --no-fund --no-audit --loglevel=error
    ) || die "npm ci 失败"
    (
        cd "$dest/collector"
        UV_PYTHON_INSTALL_DIR="$home/tools/python" UV_CACHE_DIR="$home/cache/uv" UV_PYTHON_PREFERENCE=only-managed \
            "$uv_dir/uv" sync --frozen --no-dev --quiet
    ) || die "uv sync 失败"
    touch "$dest/.complete"
fi

# ---- 5. 家目录里的命令：固定家目录，用 current 的 runtime.env 指定的 Node 运行 ----
quoted_home="$(printf '%s' "$home" | sed "s/'/'\\\\''/g")"
cat >"$tmp/x-follower" <<EOF
#!/bin/sh
# x-follower 的命令。由安装脚本生成，重新安装或更新时会覆盖，不要手改。
X_FOLLOWER_HOME='$quoted_home'
export X_FOLLOWER_HOME
_code="\$X_FOLLOWER_HOME/current"
_node="\$(RT_MANIFEST="\$_code/runtime.env" RT_TOOLS="\$X_FOLLOWER_HOME/tools" sh -c '. "\$0" && rt_node_dir' "\$_code/scripts/runtime.sh")" || exit 1
NODE_ENV=production
export NODE_ENV
exec "\$_node/bin/node" "\$_code/dist/server/cli.js" "\$@"
EOF
chmod 755 "$tmp/x-follower"
mv -f "$tmp/x-follower" "$home/bin/x-follower"

# ---- 6. 切换 current：先建新链接再改名覆盖，改名是原子的（mv 碰到指向目录的链接会搬进目录里，所以用 Node 的 rename）----
previous="$(readlink "$home/current" 2>/dev/null || true)"
if [ "$previous" != "versions/$version" ]; then
    rm -f "$home/current.new"
    ln -s "versions/$version" "$home/current.new"
    RT_MANIFEST="$dest/runtime.env"
    RT_TOOLS="$home/tools"
    . "$dest/scripts/runtime.sh"
    "$(rt_node_dir)/bin/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$home/current.new" "$home/current"
fi

# ---- 7. 只留当前和上一个版本（回退用）、正在运行的服务用的版本，以及它们用到的 Node、uv ----
# 服务按真实路径加载代码，current 换了它还在用原来的目录；删了它，页面和 worker 都会坏掉（连续更新两次而不重启时）。
# 经控制 socket 问它的代码目录（src/server/control.ts）；回答了却说不出来（更早的版本），就这次不清理。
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

# ---- 8. 把命令链接进 ~/.local/bin ----
if [ "$link" = 1 ]; then
    mkdir -p "$HOME/.local/bin"
    target="$HOME/.local/bin/x-follower"
    if [ -e "$target" ] && [ "$(readlink "$target" 2>/dev/null || true)" != "$home/bin/x-follower" ]; then
        say "提示：$target 已经存在，而且不是这次安装的，没有覆盖。可以直接用 $home/bin/x-follower。"
    else
        ln -sfn "$home/bin/x-follower" "$target"
        case ":$PATH:" in
            *":$HOME/.local/bin:"*) ;;
            *) say "提示：$HOME/.local/bin 不在 PATH 里。把 export PATH=\"\$HOME/.local/bin:\$PATH\" 加进 shell 的配置文件，或者直接用 $home/bin/x-follower。" ;;
        esac
    fi
fi

# ---- 9. 装成了后台服务的，重启它用上新版本（没装就什么也不做）----
service_restarted=0
if [ -n "$running_root" ] && [ "$(basename "$running_root")" != "$version" ]; then
    if "$home/bin/x-follower" service restart --if-installed >"$tmp/service.log" 2>&1; then
        grep -q "后台服务" "$tmp/service.log" && service_restarted=1
    else
        say "提示：重启后台服务没有成功，可以稍后执行 x-follower service restart："
        cat "$tmp/service.log" >&2
    fi
fi

say ""
if [ -n "$previous" ] && [ "$previous" != "versions/$version" ]; then
    say "已更新到 x-follower ${version}（家目录 ${home}）。"
    if [ "$service_restarted" = 1 ]; then
        say "后台服务已重启，用上了 ${version}。"
    elif [ -n "$running_root" ]; then
        say "正在运行的服务还是更新前的版本，重启后才用上 ${version}。"
    fi
else
    say "已安装 x-follower ${version}（家目录 ${home}）。"
    say "下一步：x-follower password 设置网页的登录密码，再 x-follower service install 装成后台服务（或者 x-follower start 在前台运行）。"
fi
