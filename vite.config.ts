import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { peekConfig } from "./src/server/commands/config";
import { homePaths, resolveHome } from "./src/server/paths";
import { faviconSvg } from "./src/web/logoShape";

// favicon 由标志的形状生成（src/web/logoShape.ts），不另存一份：开发时直接返回，构建时写进 dist/web。
function favicon(): Plugin {
  return {
    name: "tidemarx-favicon",
    configureServer(server) {
      server.middlewares.use("/favicon.svg", (_req, res) => {
        res.setHeader("content-type", "image/svg+xml");
        res.end(faviconSvg());
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "favicon.svg", source: faviconSvg() });
    },
  };
}

// 开发时 Vite 只管前端，/api 转发给 tsx watch 跑的 Node 服务。地址和后端用同一个来源：开发家目录（TIDEMARX_HOME）的
// config.env 和同名环境变量（src/server/commands/config.ts），不写死端口。写死过 8787：开发家目录换了端口以后，
// 开发页面悄悄连到了同一台机器上装好的那份 tidemarx。
function apiTarget(): string {
  const { host, port } = peekConfig(homePaths(resolveHome()).config);
  // 监听所有网卡时从本机连 127.0.0.1。
  return `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${port}`;
}

export default defineConfig({
  plugins: [react(), favicon()],
  build: { outDir: "dist/web", emptyOutDir: true },
  server: { proxy: { "/api": apiTarget() } },
});
