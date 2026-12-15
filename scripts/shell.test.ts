import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// shell 脚本里 $变量 紧跟着中文（如 "$version（"）时，UTF-8 的 locale 下 bash 会把中文当成变量名的一部分，
// set -u 时直接报 unbound variable 退出（安装脚本在最后一步失败过，env -i 清掉 locale 的测试里看不出来）。
// 变量后面紧跟非 ASCII 字符时必须写成 ${变量}。
it("braces every shell variable that is followed by a non-ASCII character", () => {
  const dir = import.meta.dirname;
  const offenders = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sh"))
    .flatMap((f) =>
      fs
        .readFileSync(path.join(dir, f), "utf8")
        .split("\n")
        .flatMap((line, i) => (/\$[A-Za-z_]\w*[^\x00-\x7F]/.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
    );
  expect(offenders).toEqual([]);
});
