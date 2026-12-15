# 把开发环境的 Node、npm、uv 放到 PATH 最前面（像 Python venv 的 activate），家目录设成仓库里的 .dev/home。
# 设计见 docs/install.md“开发环境”。
# 用法：在仓库里 `source scripts/dev-env.sh`（bash、zsh 都行）；装了 direnv 的话，仓库的 .envrc 会自动做这件事。
# 运行时由 scripts/dev-setup.sh 按 runtime.env 下载到 .dev/tools/；版本变了重新 source 就换过去。
# 只设环境变量，不在当前 shell 里留下函数。

_xf_root="${XF_DEV_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
if [ ! -f "$_xf_root/runtime.env" ]; then
    echo "dev-env.sh：没找到 runtime.env，请在 x-follower 仓库里 source 它。" >&2
else
    # 目录名由 runtime.env 和当前平台决定，在子进程里算，免得把 runtime.sh 的函数留在当前 shell。
    _xf_dirs="$(RT_MANIFEST="$_xf_root/runtime.env" RT_TOOLS="$_xf_root/.dev/tools" sh -c '. "$0" && rt_node_dir && rt_uv_dir' "$_xf_root/scripts/runtime.sh")"
    _xf_node="$(printf '%s\n' "$_xf_dirs" | sed -n 1p)"
    _xf_uv="$(printf '%s\n' "$_xf_dirs" | sed -n 2p)"
    if [ ! -f "$_xf_node/.complete" ] || [ ! -f "$_xf_uv/.complete" ]; then
        echo "dev-env.sh：开发环境的运行时还没准备好（或 runtime.env 换了版本），先运行 scripts/dev-setup.sh。" >&2
    fi
    # 去掉之前 source 时加进 PATH 的 .dev/tools 条目，再加上当前版本的。
    PATH="$(printf '%s' "$PATH" | awk -v RS=: -v ORS=: -v p="$_xf_root/.dev/tools/" 'index($0, p) != 1' | sed 's/:$//')"
    export PATH="$_xf_node/bin:$_xf_uv:$PATH"
    # uv 下载的 Python 和缓存都放在 .dev 里，删掉 .dev 就是全新的环境，也不碰 ~/.local/share/uv、~/.cache/uv。
    export UV_PYTHON_INSTALL_DIR="$_xf_root/.dev/tools/python"
    export UV_CACHE_DIR="$_xf_root/.dev/cache"
    # 开发用的家目录，布局和安装后的 ~/.x-follower 一样（见 src/server/paths.ts）。总是覆盖：
    # shell 里留着的 X_FOLLOWER_HOME 可能指向装好的那份，开发时不能碰它。做试验时在命令前面临时改：
    # X_FOLLOWER_HOME=.local/try/<名字> npm run dev
    export X_FOLLOWER_HOME="$_xf_root/.dev/home"
fi
unset _xf_root _xf_dirs _xf_node _xf_uv
