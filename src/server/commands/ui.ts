import pc from "picocolors";

// 命令行输出的样式（tidemarx 的各个命令共用）。颜色由 picocolors 决定：输出不是终端、设了 NO_COLOR 或 TERM=dumb 时
// 自动不带颜色，写进日志、被脚本 grep 时都是纯文字。交互（问密码、确认、等待动画）用 @clack/prompts，见 setup.ts。

export const color = pc;

/** 终端里的显示宽度：中日韩文字和全角符号占两格，其余一格（够对齐命令输出里的标签用）。 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    w += (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ? 2 : 1;
  }
  return w;
}

export const padEnd = (s: string, width: number) => s + " ".repeat(Math.max(0, width - displayWidth(s)));

/** 键值对齐的几行：标签暗色，值照常。值里有换行时，后面几行缩进到值的位置。 */
export function table(rows: [label: string, value: string][]): string {
  const width = Math.max(...rows.map(([l]) => displayWidth(l))) + 2;
  return rows
    .map(([label, value]) =>
      value
        .split("\n")
        .map((line, i) => (i === 0 ? color.dim(padEnd(label, width)) : " ".repeat(width)) + line)
        .join("\n"),
    )
    .join("\n");
}

export const ok = (message: string) => console.log(`${color.green("✓")} ${message}`);
export const warn = (message: string) => console.warn(`${color.yellow("!")} ${message}`);
export const fail = (message: string) => console.error(`${color.red("✗")} ${message}`);
export const hint = (message: string) => console.log(color.dim(message));
/** 命令名在说明文字里高亮。 */
export const cmd = (s: string) => color.cyan(s);
