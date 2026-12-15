import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApi } from "./app";
import { createAuth } from "./auth";
import { createCollector } from "./collector";
import { createProfiles } from "./profiles";
import { openDatabase } from "./db";
import { httpWorker } from "./worker";

// 配置都来自环境变量，默认值适合本机开发。
const DB_FILE = process.env.X_FOLLOWER_DB ?? "data/x-follower.sqlite";
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1"; // 只监听本机；远程访问走 Cloudflare Tunnel
// 采集服务（twscrape worker）的地址，只在本机。没运行时网页照常可用，只是不能自动采集。
const WORKER_URL = process.env.X_FOLLOWER_WORKER ?? "http://127.0.0.1:8788";
const TICK_MS = 60_000;
const WEB_DIR = path.relative(process.cwd(), path.join(import.meta.dirname, "../../dist/web"));

const db = openDatabase(DB_FILE);
const worker = httpWorker(WORKER_URL);
const collector = createCollector(db, worker);
const profiles = createProfiles(db, worker);
collector.recoverInterrupted();
// 每分钟看一次有没有到点要采集的账号。
const ticker = setInterval(() => collector.tick(), TICK_MS);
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
  console.log(`x-follower 在 http://${HOST}:${info.port}，数据库 ${DB_FILE}`);
  if (!auth.passwordSet()) console.warn("还没有设置登录密码，网页上谁也登录不了。在项目目录执行 npm run password 设置。");
});

const shutdown = () => {
  clearInterval(ticker);
  // 进行中的采集不等：下次启动时会记为中断。
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
