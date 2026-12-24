#!/bin/sh
# 准备开发环境：按 runtime.env 下载并核对 Node、uv 到 .dev/tools/，再装 npm 和 worker 的依赖（Python 由 uv 按
# collector/.python-version 下载）。可以重复运行：已经装好的跳过；runtime.env 换了版本就装新的、删掉旧的。
# 设计见 docs/install.md“开发环境”。
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RT_MANIFEST="$ROOT/runtime.env"
RT_TOOLS="$ROOT/.dev/tools"
. "$ROOT/scripts/runtime.sh"

mkdir -p "$RT_TOOLS"
chmod 700 "$ROOT/.dev" # 以后开发用的家目录（含采集账号的 cookie）也在这里

rt_install_node
rt_install_uv

# 删掉别的版本的 Node、uv（只删 .dev/tools 里按我们的命名规则装的目录）。
keep_node="$(basename "$(rt_node_dir)")"
keep_uv="$(basename "$(rt_uv_dir)")"
for d in "$RT_TOOLS"/node-v* "$RT_TOOLS"/uv-*; do
    [ -d "$d" ] || continue
    case "$(basename "$d")" in
        "$keep_node" | "$keep_uv") ;;
        *) echo "删除旧版本 $(basename "$d")" && rm -rf "$d" ;;
    esac
done

TIDEMARX_DEV_ROOT="$ROOT"
. "$ROOT/scripts/dev-env.sh"
cd "$ROOT"

echo "安装 npm 依赖…"
npm ci
echo "安装 worker 的依赖…"
uv sync --project collector --frozen

echo
echo "开发环境准备好了：Node $(node -v)，$(uv --version)，Python $(collector/.venv/bin/python -c 'import platform; print(platform.python_version())')。"
echo "在当前 shell 里执行 source scripts/dev-env.sh 后再运行 npm 脚本（装了 direnv 的话进目录会自动生效）。"
