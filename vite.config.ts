import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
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

// 开发时 Vite 只管前端，/api 转发给 tsx watch 跑的 Node 服务（端口见 src/server/commands/start.ts）。
export default defineConfig({
  plugins: [react(), favicon()],
  build: { outDir: "dist/web", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8787" } },
});
