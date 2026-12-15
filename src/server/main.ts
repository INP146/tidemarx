import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApi } from "./app";
import { createAuth } from "./auth";
import { createCollector } from "./collector";
import { createProfiles } from "./profiles";
import { openDatabase } from "./db";
import { homePaths, resolveHome, WORKER_PYTHON } from "./paths";
import { httpWorker } from "./worker";
import { superviseWorker } from "./workerProcess";

// 文件位置都由家目录推出（X_FOLLOWER_HOME，见 paths.ts）；端口和监听地址以后放进家目录的 config.env。
const paths = homePaths(resolveHome());
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1"; // 只监听本机；远程访问走 Cloudflare Tunnel
const TICK_MS = 60_000;
const WEB_DIR = path.relative(process.cwd(), path.join(import.meta.dirname, "../../dist/web"));

// 家目录里的文件（数据库里有密码哈希和会话）只给本用户读写。
process.umask(0o077);
fs.mkdirSync(paths.home, { recursive: true });
const db = openDatabase(paths.db);
// 采集服务（twscrape worker）由这个进程带起和监视（workerProcess.ts）。它没就绪时网页照常可用，只是不能采集。
const worker = httpWorker(paths.workerSocket);
const workerProcess = superviseWorker({
  // -I：不让 PYTHONPATH、当前目录等影响 worker 加载哪份代码。
  command: WORKER_PYTHON,
  args: ["-I", "-m", "x_follower_worker", "--socket", paths.workerSocket, "--data", paths.workerData],
  cwd: paths.home,
  health: () => worker.health(),
});
workerProcess.start();
const collector = createCollector(db, worker);
const profiles = createProfiles(db, worker);
collector.recoverInterrupted();
// 每分钟看一次有没有到点要采集的账号。worker 没就绪（刚启动、正在重启）时跳过，免得白白用掉一次排期。
const ticker = setInterval(() => {
  if (workerProcess.ready) collector.tick();
}, TICK_MS);
// 生产环境经 HTTPS 访问（Cloudflare Tunnel 或反向代理），登录 cookie 带 Secure；开发时是 http://localhost。
const auth = createAuth(db, { secureCookie: process.env.NODE_ENV === "production" });
const app = new Hono();
app.route("/api", createApi(db, collector, profiles, auth));

// 生产模式下由同一个进程提供前端；开发时前端由 Vite 提供。
if (process.env.NODE_ENV === "production") {
  app.use("/*", serveStatic({ root: WEB_DIR }));
  app.get("/*", serveStatic({ path: path.join(WEB_DIR, "index.html") })); // SPA 回落
}

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`x-follower 在 http://${HOST}:${info.port}，家目录 ${paths.home}`);
  if (!auth.passwordSet()) console.warn("还没有设置登录密码，网页上谁也登录不了。在项目目录执行 npm run password 设置。");
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(ticker);
  // 进行中的采集不等：下次启动时会记为中断。
  server.close();
  void workerProcess.stop().finally(() => {
    db.close();
    process.exit(0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
