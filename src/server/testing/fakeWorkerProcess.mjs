// 测试用的假 worker 进程（workerProcess.test.ts）：和真的 worker 一样监听 --socket、提供 /health、
// 标准输入读到结尾就退出。--mode 控制异常行为：crash（启动后马上以退出码 3 退出）、
// ignore-term（不理 SIGTERM，只能 SIGKILL）。每次启动往 --starts 指定的文件追加一行 PID。
import { appendFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { socket: { type: "string" }, mode: { type: "string" }, starts: { type: "string" } } });
appendFileSync(values.starts, `${process.pid}\n`);

if (values.mode === "crash") {
  setTimeout(() => process.exit(3), 20);
} else {
  rmSync(values.socket, { force: true }); // 真的 worker 会先确认没人在听再清掉上次留下的（prepare_socket）
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ twscrapeVersion: "fake" }));
  }).listen(values.socket);
  const quit = () => server.close(() => process.exit(0));
  process.stdin.on("end", quit);
  process.stdin.resume();
  if (values.mode === "ignore-term") process.on("SIGTERM", () => {});
  else process.on("SIGTERM", quit);
}
