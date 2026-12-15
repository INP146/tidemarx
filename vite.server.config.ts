import { defineConfig } from "vite";

// 后端的生产构建：把 src/server 打包成 dist/server 里的 ESM（运行时不再需要 tsx）。设计见 docs/install.md“发布物”。
// - 入口只有 cli.ts；各子命令是动态 import，打包成同一目录下的几个文件。
// - 输出在 dist/server/，和 src/server/ 到仓库根目录的层数相同，所以代码目录里的位置（src/server/paths.ts 的 CODE_ROOT）
//   开发和发布物里算法一样。
// - npm 包不打进去（SSR 构建的默认做法），发布物里带 package.json 和锁文件，安装时 npm ci --omit=dev。
export default defineConfig({
  build: {
    ssr: "src/server/cli.ts",
    outDir: "dist/server",
    emptyOutDir: true,
    target: "node26",
    minify: false,
    sourcemap: false,
    rolldownOptions: { output: { format: "esm", entryFileNames: "[name].js", chunkFileNames: "[name]-[hash].js" } },
  },
});
