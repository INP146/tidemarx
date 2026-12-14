import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApi } from "./app";
import { openDatabase } from "./db";

// 配置都来自环境变量，默认值适合本机开发。
const DB_FILE = process.env.X_FOLLOWER_DB ?? "data/x-follower.sqlite";
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1"; // 只监听本机；远程访问走 Cloudflare Tunnel
const WEB_DIR = path.relative(process.cwd(), path.join(import.meta.dirname, "../../dist/web"));

const db = openDatabase(DB_FILE);
const app = new Hono();
app.route("/api", createApi(db));

// 生产模式下由同一个进程提供前端；开发时前端由 Vite 提供。
if (process.env.NODE_ENV === "production") {
  app.use("/*", serveStatic({ root: WEB_DIR }));
  app.get("/*", serveStatic({ path: path.join(WEB_DIR, "index.html") })); // SPA 回落
}

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`x-follower 在 http://${HOST}:${info.port}，数据库 ${DB_FILE}`);
});

const shutdown = () =>
  server.close(() => {
    db.close();
    process.exit(0);
  });
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
