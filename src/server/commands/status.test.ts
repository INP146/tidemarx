import { stripVTControlCharacters } from "node:util";
import { expect, it } from "vitest";
import { formatBytes, formatLocalTime, formatStatus as formatColored } from "./status";

// CI 上（设了 CI 变量）picocolors 会带上颜色，这里只比文字。
const formatStatus = (...args: Parameters<typeof formatColored>) => stripVTControlCharacters(formatColored(...args));

it("formats sizes", () => {
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(1536)).toBe("1.5 KB");
  expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
});

it("formats times in local time to the second", () => {
  const d = new Date(2026, 0, 2, 3, 4, 5);
  expect(formatLocalTime(d.toISOString())).toBe("2026-01-02 03:04:05");
});

it("reports a running server", () => {
  const text = formatStatus({
    home: "/srv/tidemarx",
    version: "1.0.0",
    codeRoot: "/srv/tidemarx/versions/1.0.0",
    server: { pid: 42, url: "http://127.0.0.1:8787", home: "/srv/tidemarx", startedAt: "2026-01-01T00:00:00.000Z", workerReady: true, version: "1.0.0", codeRoot: "/srv/tidemarx/versions/1.0.0" },
    db: { file: "/srv/tidemarx/data/tidemarx.sqlite", bytes: 2048 },
    service: "launchd：tidemarx",
  });
  expect(text).toBe(
    [
      "服务      ● 运行中  http://127.0.0.1:8787",
      `          PID 42 · 采集服务就绪 · 启动于 ${formatLocalTime("2026-01-01T00:00:00.000Z")}`,
      "版本      1.0.0",
      "后台服务  已安装（launchd：tidemarx）",
      "家目录    /srv/tidemarx",
      "数据库    /srv/tidemarx/data/tidemarx.sqlite（2.0 KB）",
    ].join("\n"),
  );
});

it("reports a stopped development checkout without a database", () => {
  const text = formatStatus({ home: "/repo/.dev/home", version: undefined, codeRoot: "/repo", server: undefined, service: undefined, db: { file: "/repo/.dev/home/data/tidemarx.sqlite", bytes: undefined } });
  expect(text).toContain("服务      ○ 没有运行");
  expect(text).toContain("版本      开发版（代码在 /repo）");
  expect(text).toContain("（还没有建）");
  expect(text).toContain("后台服务  没有安装");
});

it("says when the running server is older than the installed version", () => {
  const text = formatStatus({
    home: "/srv/tidemarx",
    version: "1.1.0",
    codeRoot: "/srv/tidemarx/versions/1.1.0",
    server: { pid: 42, url: "http://127.0.0.1:8787", home: "/srv/tidemarx", startedAt: "2026-01-01T00:00:00.000Z", workerReady: true, version: "1.0.0", codeRoot: "/srv/tidemarx/versions/1.0.0" },
    db: { file: "/srv/tidemarx/data/tidemarx.sqlite", bytes: 2048 },
    service: undefined,
  });
  expect(text.split("\n")[2]).toBe("          正在运行的是 1.0.0，重启后才用上 1.1.0");
});
