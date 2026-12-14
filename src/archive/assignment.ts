import { ArchiveError } from "./errors";

// 归档里的 .js 文件形如 `window.YTD.follower.part0 = [...]`，等号后面是严格 JSON。
// 只截取等号后面的部分交给 JSON.parse，绝不执行文件内容。
const PREFIX = /^﻿?\s*window\.([A-Za-z0-9_.$]+)\s*=\s*/;

/** 解析 `window.<name> = <JSON>`，并确认变量名是预期的那个。 */
export function parseAssignment(text: string, expectedName: string, file: string): unknown {
  const m = PREFIX.exec(text);
  if (!m) throw new ArchiveError("bad-format", `${file} 不是归档的数据文件（开头不是 window.xxx = ）`);
  if (m[1] !== expectedName) {
    throw new ArchiveError("bad-format", `${file} 的变量名是 ${m[1]}，应为 ${expectedName}`);
  }
  try {
    return JSON.parse(text.slice(m[0].length).replace(/;?\s*$/, ""));
  } catch (e) {
    throw new ArchiveError(
      "bad-format",
      `${file} 不是合法的 JSON（是否被编辑器格式化过？）：${(e as Error).message}`,
    );
  }
}
