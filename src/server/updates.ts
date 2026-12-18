// 网页上的更新（设计见 docs/install.md“更新与回退”）：查 GitHub 上有没有更新的版本，点了就装好并换过去。
// 查哪些版本由 config.env 的 UPDATE_CHANNEL 决定：默认只要正式版；prerelease 也要预发布（装着 rc 测试新版本时用）。
//
// 装：服务下载那个版本的 install.sh（核对哈希，和 tidemarx update 同一段代码），带 --no-restart 运行它。
// 它把新版本装进 versions/、切换 current，这期间旧版本照常提供网页。不让它重启服务：重启命令是这个服务的子进程执行的，
// macOS 上 launchctl bootout 会连它一起结束，bootstrap 就执行不到，服务停掉。
// 换：装成后台服务的（startedByService），装好以后服务以 RESTART_EXIT_CODE 退出，launchd（KeepAlive）/ systemd
// （Restart=on-failure）把它拉起来，启动器按 current 找到的就是新版本，再照常升级数据。前台运行的没人拉起，只装好、提示重启。
//
// 只能更新到这个渠道里最新的版本，不能选版本：降级在网页上没有意义（旧版本不读升级过的数据），偷到会话的人也不能拿它把服务弄挂。
// 回退和装指定的版本用命令行。开发环境（没有 release.json）不检查也不能更新。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { type AvailableRelease, type UpdateChannel, type UpdateState, type UpdateStatus, versionLabel } from "../shared/update";
import { fetchInstaller } from "./commands/update";
import type { ReleaseInfo } from "./commands/releaseInfo";
import { compareVersions, isPrerelease, isVersion } from "./commands/version";
import type { Paths } from "./paths";

/** 为了换成新版本而退出时的退出码（EX_TEMPFAIL）。非零，后台服务才会把它拉起来。 */
export const RESTART_EXIT_CODE = 75;
/** 启动后多久第一次检查（不和启动抢），之后每天一次。 */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 24 * 3600_000;
/** 页面上看得到的安装输出行数。 */
const LOG_TAIL = 40;

export class UpdateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface UpdaterOptions {
  /** 正在运行的发布版本；开发环境是 undefined。 */
  release: ReleaseInfo | undefined;
  /** 装成了后台服务：退出后会被拉起。 */
  supervised: boolean;
  channel: UpdateChannel;
  /** 查这个渠道里最新的版本；一个都没有时返回 null。 */
  fetchLatest: (repository: string, channel: UpdateChannel) => Promise<AvailableRelease | null>;
  /** 装好那个版本（切换 current，不重启服务）；失败时抛错。onLine 收到安装脚本的每行输出。 */
  install: (repository: string, version: string, onLine: (line: string) => void) => Promise<void>;
  /** 退出，让后台服务以新版本把它拉起来。 */
  restart: () => void;
  now?: () => Date;
  /** 装好以后等多久再退出：让页面来得及看到“正在重启”。 */
  restartDelayMs?: number;
}

export function createUpdater(o: UpdaterOptions) {
  const now = () => (o.now ?? (() => new Date()))().toISOString();
  let checkedAt: string | null = null;
  let latest: AvailableRelease | null = null;
  let checkError: string | null = null;
  let state: UpdateState = { kind: "idle" };
  let log: string[] = [];
  let checking: Promise<void> | null = null;
  let installing: Promise<void> = Promise.resolve();

  const current = o.release?.version ?? null;
  const available = () => (current && latest && compareVersions(latest.version, current) > 0 ? latest : null);

  function status(): UpdateStatus {
    return {
      current,
      supervised: o.supervised,
      channel: o.channel,
      checkedAt,
      checkError,
      available: available(),
      state: state.kind === "installing" ? { ...state, log: log.slice(-LOG_TAIL) } : state,
    };
  }

  /** 查一次（已经在查就等那一次）。开发环境什么都不做。 */
  async function check(): Promise<UpdateStatus> {
    const release = o.release;
    if (!release) return status();
    checking ??= (async () => {
      try {
        latest = await o.fetchLatest(release.repository, o.channel);
        checkError = null;
      } catch (e) {
        checkError = e instanceof Error ? e.message : String(e);
      } finally {
        checkedAt = now();
        checking = null;
      }
    })();
    await checking;
    return status();
  }

  /** 开始装 version（必须是查到的这个渠道里最新的版本），在后台进行；返回开始后的状态。 */
  function install(version: string): UpdateStatus {
    const release = o.release;
    if (!release) throw new UpdateError("development", "开发环境不能在网页上更新：代码就是仓库本身，用 git pull。");
    if (state.kind === "installing") throw new UpdateError("busy", `正在安装 ${versionLabel(state.version)}`);
    if (state.kind === "installed")
      throw new UpdateError("installed", `${versionLabel(state.version)} 已经装好了，${state.restarting ? "服务正在重启" : "重启服务后生效"}`);
    const target = available();
    if (!target || target.version !== version) {
      throw new UpdateError(
        "not-latest",
        `只能更新到查到的最新版本${target ? ` ${versionLabel(target.version)}` : ""}；刷新页面重新检查。要装别的版本，在服务器上用 tidemarx update --version。`,
      );
    }
    log = [];
    state = { kind: "installing", version, startedAt: now(), log: [] };
    installing = (async () => {
      try {
        await o.install(release.repository, version, (line) => {
          log.push(line);
          if (log.length > 1000) log = log.slice(-LOG_TAIL);
        });
        state = { kind: "installed", version, restarting: o.supervised };
        if (o.supervised) setTimeout(o.restart, o.restartDelayMs ?? 2000);
      } catch (e) {
        state = { kind: "failed", version, message: e instanceof Error ? e.message : String(e), log: log.slice(-LOG_TAIL) };
      }
    })();
    return status();
  }

  return {
    status,
    check,
    install,
    /** 启动后过一会儿查一次，之后每天一次。返回停止的函数。 */
    startChecking(): () => void {
      if (!o.release) return () => {};
      const first = setTimeout(() => void check(), FIRST_CHECK_MS);
      const every = setInterval(() => void check(), CHECK_EVERY_MS);
      first.unref();
      every.unref();
      return () => {
        clearTimeout(first);
        clearInterval(every);
      };
    },
    /** 测试用：等进行中的检查和安装结束。 */
    async settled() {
      await checking;
      await installing;
    },
  };
}
export type Updater = ReturnType<typeof createUpdater>;

const releaseSchema = z.object({
  tag_name: z.string(),
  html_url: z.string(),
  published_at: z.string().nullable(),
  body: z.string().nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
});

/** 用 curl 发 GET（认 https_proxy 等代理设置），返回状态码和内容；连不上时抛错。 */
function curlGet(url: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const args = ["-sSL", "--proto", "=https", "--tlsv1.2", "--max-time", "30", "-w", "\n%{http_code}"];
    for (const [k, v] of Object.entries(headers)) args.push("-H", `${k}: ${v}`);
    const p = spawn("curl", [...args, url], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    p.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    p.on("error", (e) => reject(new Error(`运行 curl 失败：${e.message}`)));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`连不上 GitHub（${err.trim() || `curl 退出码 ${code}`}）`));
      const at = out.lastIndexOf("\n");
      resolve({ status: Number(out.slice(at + 1)), body: out.slice(0, at) });
    });
  });
}

/**
 * 这个渠道里最新的版本：读 Release 列表（最近 100 个，够用），去掉草稿和版本号不对的，stable 再去掉预发布，取版本号最大的。
 * 正式版和预发布走同一段代码，不用 releases/latest（它只有正式版，没有时返回 404）。
 * 不带登录：未登录的限额是每小时 60 次，一天查一次加上偶尔手动查足够。User-Agent 只写 tidemarx（GitHub 要求带一个）。
 */
export async function githubNewestRelease(repository: string, channel: UpdateChannel, get = curlGet): Promise<AvailableRelease | null> {
  const res = await get(`https://api.github.com/repos/${repository}/releases?per_page=100`, {
    Accept: "application/vnd.github+json",
    "User-Agent": "tidemarx",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  if (res.status === 403 || res.status === 429) throw new Error("GitHub 暂时限制了查询次数，过一会儿再试");
  if (res.status !== 200) throw new Error(`GitHub 返回了 ${res.status}`);
  let newest: AvailableRelease | null = null;
  for (const r of z.array(releaseSchema).parse(JSON.parse(res.body))) {
    const version = r.tag_name.startsWith("v") ? r.tag_name.slice(1) : r.tag_name;
    if (r.draft || !isVersion(version)) continue;
    if (channel === "stable" && (r.prerelease || isPrerelease(version))) continue;
    if (newest && compareVersions(version, newest.version) <= 0) continue;
    newest = { version, publishedAt: r.published_at ?? "", url: r.html_url, notes: r.body ?? "" };
  }
  return newest;
}

/** 下载那个版本的安装脚本，带 --no-restart 运行；输出逐行交给 onLine，也写进 logs/update.log（服务重启后还能看）。 */
export async function runInstaller(
  paths: Paths,
  repository: string,
  version: string,
  onLine: (line: string) => void,
  /** 测试时换成写一个假脚本。 */
  download: typeof fetchInstaller = fetchInstaller,
): Promise<void> {
  fs.mkdirSync(paths.logs, { recursive: true });
  const logFile = fs.createWriteStream(paths.updateLog);
  const emit = (line: string) => {
    logFile.write(`${line}\n`);
    onLine(line);
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-update-"));
  try {
    emit(`下载 ${version} 的安装脚本 …`);
    const script = await download(repository, version, tmp);
    const code = await new Promise<number>((resolve) => {
      // NO_COLOR：输出给网页看，不要颜色。TIDEMARX_HOME：和这个服务同一个家目录。
      const p = spawn("sh", [script, "--version", version, "--no-restart"], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, TIDEMARX_HOME: paths.home, NO_COLOR: "1" },
      });
      // 两个流各自按行切：共用一个缓冲区时，一边没换行的半行会和另一边的输出拼在一起。
      const lineReader = () => {
        let pending = "";
        return {
          take(chunk: Buffer) {
            pending += chunk.toString("utf8");
            const lines = pending.split("\n");
            pending = lines.pop()!;
            for (const l of lines) if (l.trim()) emit(l);
          },
          flush() {
            if (pending.trim()) emit(pending);
            pending = "";
          },
        };
      };
      const out = lineReader();
      const err = lineReader();
      p.stdout.on("data", (c: Buffer) => out.take(c));
      p.stderr.on("data", (c: Buffer) => err.take(c));
      p.on("error", (e) => {
        emit(`运行安装脚本失败：${e.message}`);
        resolve(1);
      });
      p.on("close", (c) => {
        out.flush();
        err.flush();
        resolve(c ?? 1);
      });
    });
    if (code !== 0) throw new Error(`安装脚本失败（退出码 ${code}），当前版本没有变；详细输出在 ${paths.updateLog}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await new Promise<void>((resolve) => logFile.end(resolve));
  }
}
