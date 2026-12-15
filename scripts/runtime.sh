# 下载并核对固定版本的 Node、uv（版本和哈希见仓库根目录的 runtime.env）。
# 由 scripts/dev-setup.sh 和 scripts/dev-env.sh 用 `.` 载入；以后的 install.sh 也用这一份，不另写。
# 只用 POSIX sh 和 macOS、常见 Linux 自带的工具（curl、tar、uname、shasum 或 sha256sum），这时机器上可能还没有 Node。
# 设计见 docs/install.md“运行时”。

# 读 runtime.env 里的一个键。不 source 它：清单里的键带连字符，也不该被当成 shell 执行。
rt_get() {
    _v="$(grep -E "^$1=" "$RT_MANIFEST" | head -n 1 | cut -d= -f2-)"
    if [ -z "$_v" ]; then
        echo "runtime.env 里没有 $1" >&2
        return 1
    fi
    printf '%s\n' "$_v"
}

# 当前平台：darwin-arm64、darwin-x64、linux-x64、linux-arm64。其他平台直接报错（不支持 Windows，见 docs/install.md）。
rt_platform() {
    case "$(uname -s)" in
        Darwin) _os=darwin ;;
        Linux)
            _os=linux
            # 只支持 glibc：Node 官方没有 musl 的安装包。
            if ldd --version 2>&1 | grep -qi musl; then
                echo "不支持 musl 的 Linux（如 Alpine）：Node 官方只提供 glibc 的安装包。" >&2
                return 1
            fi
            ;;
        *)
            echo "不支持的系统：$(uname -s)。只支持 macOS 和 Linux。" >&2
            return 1
            ;;
    esac
    case "$(uname -m)" in
        arm64 | aarch64) _arch=arm64 ;;
        x86_64 | amd64) _arch=x64 ;;
        *)
            echo "不支持的 CPU 架构：$(uname -m)。" >&2
            return 1
            ;;
    esac
    printf '%s-%s\n' "$_os" "$_arch"
}

rt_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

# 下载到临时文件，哈希对上了才返回；对不上就删掉并报错。
rt_fetch() { # url 目标文件 期望的sha256
    curl -fL --retry 3 --proto '=https' --tlsv1.2 -sS -o "$2" "$1" || {
        echo "下载失败：$1" >&2
        return 1
    }
    _got="$(rt_sha256 "$2")"
    if [ "$_got" != "$3" ]; then
        rm -f "$2"
        echo "哈希对不上：$1" >&2
        echo "  期望 $3" >&2
        echo "  实际 $_got" >&2
        return 1
    fi
}

# Node 和 uv 装好后的目录（不检查是否存在）。
rt_node_dir() { printf '%s/node-v%s-%s\n' "$RT_TOOLS" "$(rt_get NODE_VERSION)" "$(rt_platform)"; }
rt_uv_dir() { printf '%s/uv-%s-%s\n' "$RT_TOOLS" "$(rt_get UV_VERSION)" "$(rt_platform)"; }

# 解压到临时目录再整体改名，中途失败不会留下半个目录。装好的目录里写一个 .complete 标记，有它就跳过。
rt_install_node() {
    _dir="$(rt_node_dir)" || return 1
    [ -f "$_dir/.complete" ] && return 0
    _plat="$(rt_platform)" && _ver="$(rt_get NODE_VERSION)" && _sum="$(rt_get "NODE_SHA256_$_plat")" || return 1
    _name="node-v$_ver-$_plat"
    _tmp="$(mktemp -d "$RT_TOOLS/.tmp.XXXXXX")" || return 1
    echo "下载 Node ${_ver}（${_plat}）…"
    rt_fetch "https://nodejs.org/dist/v$_ver/$_name.tar.gz" "$_tmp/node.tar.gz" "$_sum" &&
        tar -xzf "$_tmp/node.tar.gz" -C "$_tmp" &&
        touch "$_tmp/$_name/.complete" &&
        rm -rf "$_dir" &&
        mv "$_tmp/$_name" "$_dir"
    _rc=$?
    rm -rf "$_tmp"
    return $_rc
}

rt_install_uv() {
    _dir="$(rt_uv_dir)" || return 1
    [ -f "$_dir/.complete" ] && return 0
    _plat="$(rt_platform)" && _ver="$(rt_get UV_VERSION)" && _sum="$(rt_get "UV_SHA256_$_plat")" || return 1
    case "$_plat" in
        darwin-arm64) _target=aarch64-apple-darwin ;;
        darwin-x64) _target=x86_64-apple-darwin ;;
        linux-x64) _target=x86_64-unknown-linux-gnu ;;
        linux-arm64) _target=aarch64-unknown-linux-gnu ;;
    esac
    _tmp="$(mktemp -d "$RT_TOOLS/.tmp.XXXXXX")" || return 1
    echo "下载 uv ${_ver}（${_plat}）…"
    rt_fetch "https://github.com/astral-sh/uv/releases/download/$_ver/uv-$_target.tar.gz" "$_tmp/uv.tar.gz" "$_sum" &&
        tar -xzf "$_tmp/uv.tar.gz" -C "$_tmp" &&
        touch "$_tmp/uv-$_target/.complete" &&
        rm -rf "$_dir" &&
        mv "$_tmp/uv-$_target" "$_dir"
    _rc=$?
    rm -rf "$_tmp"
    return $_rc
}
