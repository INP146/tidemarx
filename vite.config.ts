import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 开发时 Vite 只管前端，/api 转发给 tsx watch 跑的 Node 服务（端口见 src/server/start.ts）。
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/web", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8787" } },
});
