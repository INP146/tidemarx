import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApi } from "../app";
import { createAuth } from "../auth";
import { createCollector } from "../collector";
import { createProfiles } from "../profiles";
import { type DB, openDatabase } from "../db";
import { type Config, ConfigError, readConfig } from "./config";
import { AlreadyRunning, ControlError, type ControlServer, listenControl } from "./control";
import { CODE_ROOT, type Paths, WEB_DIR, WORKER_PYTHON } from "../paths";
import { readReleaseInfo } from "./releaseInfo";
import { createMedia } from "../posts/media";
import { httpWorker } from "../worker/worker";
import { superviseWorker } from "../worker/workerProcess";
import { siteStorage } from "../storage";
import { createUpdater, githubNewestRelease, RESTART_EXIT_CODE, runInstaller } from "../updates";
import { startedByService } from "./service";

// tidemarx start：在前台运行服务（网页和 API，带起采集服务）。设计见 docs/install.md“统一的命令”。

const TICK_MS = 60_000;

export async function start(paths: Paths): Promise<number> {
  // 家目录里的文件（数据库里有密码哈希和会话）只给本用户读写。
  process.umask(0o077);
  fs.mkdirSync(paths.home, { recursive: true });
  // 端口和监听地址（家目录的 config.env，同名环境变量优先）。默认只监听本机；远程访问走 Cloudflare Tunnel 或反向代理。
  let config: Config;
  try {
    config = readConfig(paths.config);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`没有启动：${e.message}`);
    return 1;
  }
  // 采集服务（twscrape worker）由这个进程带起和监视（workerProcess.ts）。它没就绪时网页照常可用，只是不能采集。
  const worker = httpWorker(paths.workerSocket);
  const supervised = superviseWorker({
    // -I：不让 PYTHONPATH、当前目录等影响 worker 加载哪份代码。
    command: WORKER_PYTHON,
    args: ["-I", "-m", "tidemarx_worker", "--socket", paths.workerSocket, "--data", paths.workerData],
    cwd: paths.home,
    health: () => worker.health(),
  });

  const release = readReleaseInfo();
  // 先占住控制 socket（单实例锁），再碰数据库、带起 worker。
  const startedAt = new Date().toISOString();
  let url = "";
  let control: ControlServer;
  try {
    control = await listenControl(paths.serverSocket, () => ({
      pid: process.pid,
      url,
      home: paths.home,
      startedAt,
      workerReady: supervised.ready,
      version: release?.version ?? null,
      codeRoot: CODE_ROOT,
    }));
  } catch (e) {
    if (!(e instanceof ControlError)) throw e;
    console.error(e instanceof AlreadyRunning ? `${e.message}没有再启动一个。` : `没有启动：${e.message}`);
    return 1;
  }
  // 数据比这个版本旧时在这里升级（docs/data-versioning.md）：占住单实例锁之后、带起 worker 之前，没有别的进程在写。
  let db: DB;
  try {
    db = openDatabase(paths, {
      migrate: true,
      onMigrating: (from, to) => console.log(`升级数据：${from} → ${to}（先备份到 ${paths.backups}）…`),
    });
  } catch (e) {
    console.error(`没有启动：${e instanceof Error ? e.message : String(e)}`);
    await control.close();
    return 1;
  }
  supervised.start();
  const collector = createCollector(db, worker);
  const profiles = createProfiles(db, worker);
  collector.recoverInterrupted();
  const media = createMedia(db, config.mediaDir ?? paths.media, { mustExist: config.mediaDir !== undefined });
  media.recover();
  // 每分钟看一次有没有到点要采集的账号。worker 没就绪（刚启动、正在重启）时跳过，免得白白用掉一次排期。
  const ticker = setInterval(() => {
    if (supervised.ready) collector.tick();
    media.tick(); // 不经过 worker
  }, TICK_MS);
  // 生产环境经 HTTPS 访问（Cloudflare Tunnel 或反向代理）时登录 cookie 带 Secure，本机直接打开时不带；开发时都不带。
  const auth = createAuth(db, { secureCookie: process.env.NODE_ENV === "production" ? "unless-loopback" : "never" });
  // 网页上的更新：装好以后，装成后台服务的退出、被拉起时用上新版本；前台运行的只装好（src/server/updates.ts）。
  const updater = createUpdater({
    release,
    supervised: startedByService(),
    channel: config.updateChannel,
    fetchLatest: (repository, channel) => githubNewestRelease(repository, channel),
    install: (repository, version, onLine) => runInstaller(paths, repository, version, onLine),
    restart: () => {
      console.log("新版本装好了，退出，由后台服务以新版本重新启动。");
      shutdown(RESTART_EXIT_CODE);
    },
  });
  const stopChecking = updater.startChecking();
  const app = new Hono();
  app.route("/api", createApi(db, collector, profiles, auth, { updater, media, storage: () => siteStorage(db, paths, config.mediaDir) }));

  // 生产模式下由同一个进程提供前端；开发时前端由 Vite 提供。
  if (process.env.NODE_ENV === "production") {
    // serveStatic 的 root 按当前目录的相对路径算。
    const webRoot = path.relative(process.cwd(), WEB_DIR);
    app.use("/*", serveStatic({ root: webRoot }));
    app.get("/*", serveStatic({ path: path.join(webRoot, "index.html") })); // SPA 回落
  }

  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    url = `http://${config.host}:${info.port}`;
    console.log(`tidemarx 在 ${url}，家目录 ${paths.home}`);
    if (!auth.passwordSet()) console.warn("还没有设置登录密码，网页上谁也登录不了。执行 tidemarx password 设置。");
  });

  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(ticker);
    stopChecking();
    // 进行中的采集不等：下次启动时会记为中断。没下载完的图片和视频下次重新下载。
    server.close();
    void Promise.allSettled([supervised.stop(), control.close(), media.stop()]).finally(() => {
      db.close();
      process.exit(code);
    });
  };
  // 端口被占（常见的是同一台机器上另一个家目录的 tidemarx，比如开发环境和装好的那份）：说明怎么换端口，不崩出堆栈。
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(
      e.code === "EADDRINUSE"
        ? `没有启动：${config.host}:${config.port} 已经被别的程序占用（可能是另一个家目录的 tidemarx）。在 ${paths.config} 里改 PORT，或者临时用环境变量 PORT=… 换一个端口。`
        : `没有启动：监听 ${config.host}:${config.port} 失败：${e.message}`,
    );
    shutdown(1);
  });
  process.on("SIGINT", () => shutdown());
  process.on("SIGTERM", () => shutdown());
  // 一直运行到收到信号；shutdown 自己退出进程。
  return new Promise<never>(() => {});
}
