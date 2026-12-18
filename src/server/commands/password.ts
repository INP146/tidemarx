import fs from "node:fs";
import readline from "node:readline";
import { createAuth, hashPassword, MIN_PASSWORD_LENGTH } from "../auth";
import { openDatabase } from "../db";
import type { Paths } from "../paths";
import { color, fail, ok } from "./ui";

// tidemarx password：设置或重设网页的登录密码（设计见 docs/architecture.md「登录」）。
// 只能在服务器上运行，网页上不能设密码。重设后已有的登录全部失效。服务运行着也可以执行。
// 终端里用和 setup 一样的提示（@clack/prompts，输两次、不显示）；不是终端时（管道、脚本）从标准输入读第一行。

async function readFirstLine(): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    rl.close();
    return line;
  }
  return "";
}

/** 写入新密码（已经校验过长度）。返回之前有没有设过。 */
export async function setPassword(paths: Paths, pw: string): Promise<{ had: boolean }> {
  process.umask(0o077); // 和服务一样：家目录里的文件只给本用户读写
  // 不升级数据：服务可能还是旧版本在跑，升级只由新版本的 start 做（数据旧了会报 UpgradeRequired）。
  const db = openDatabase(paths);
  try {
    const auth = createAuth(db, { secureCookie: "never" });
    const had = auth.passwordSet();
    auth.setPasswordHash(await hashPassword(pw));
    return { had };
  } finally {
    db.close();
  }
}

/** 是否已经设过密码。还没有数据库时是 false，并且不建库。 */
export function passwordIsSet(paths: Paths): boolean {
  if (!fs.existsSync(paths.db)) return false;
  const db = openDatabase(paths);
  try {
    return createAuth(db, { secureCookie: "never" }).passwordSet();
  } finally {
    db.close();
  }
}

/** 终端里：和 setup 一样的提示。 */
async function interactive(paths: Paths): Promise<number> {
  const p = await import("@clack/prompts");
  const { answered, askNewPassword, Cancelled, configurePrompts } = await import("./prompts");
  configurePrompts();
  p.intro(color.inverse(" tidemarx ") + color.dim("  登录密码"));
  try {
    const had = passwordIsSet(paths);
    if (had) {
      p.log.warn("已经设过密码。重设后，所有设备上的登录都会失效，要用新密码重新登录。");
      if (!answered(await p.confirm({ message: "要重设吗？", initialValue: true, active: "重设", inactive: "不改" }))) {
        p.outro("没有修改。");
        return 0;
      }
    }
    const pw = await askNewPassword(had);
    const s = p.spinner();
    s.start("保存");
    await setPassword(paths, pw);
    s.stop(had ? "已重设密码，已有的登录全部失效。" : "已设置密码。");
    p.outro(had ? "用新密码重新登录网页。" : "现在可以登录网页了。");
    return 0;
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    p.cancel("已取消，没有修改。");
    return 1;
  }
}

export async function password(paths: Paths): Promise<number> {
  if (process.stdin.isTTY && process.stdout.isTTY) return interactive(paths);
  const pw = await readFirstLine();
  if (pw.length < MIN_PASSWORD_LENGTH) {
    fail(`密码至少 ${MIN_PASSWORD_LENGTH} 个字符，没有修改。`);
    return 1;
  }
  const { had } = await setPassword(paths, pw);
  ok(had ? "已重设密码，已有的登录全部失效。" : "已设置密码。");
  return 0;
}
