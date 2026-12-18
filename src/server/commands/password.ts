import fs from "node:fs";
import readline from "node:readline";
import { Writable } from "node:stream";
import { createAuth, hashPassword, MIN_PASSWORD_LENGTH } from "../auth";
import { openDatabase } from "../db";
import type { Paths } from "../paths";
import { fail, hint, ok } from "./ui";

// tidemarx password：设置或重设网页的登录密码（设计见 docs/architecture.md「登录」）。
// 只能在服务器上运行，网页上不能设密码。重设后已有的登录全部失效。服务运行着也可以执行。
// 终端里输入时不回显；不是终端时（管道、脚本）从标准输入读第一行。

/** 不回显的输入：readline 的输出接到一个只在需要时才写的流上。 */
function askHidden(prompt: string): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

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

export async function password(paths: Paths): Promise<number> {
  let pw: string;
  if (process.stdin.isTTY) {
    hint("输入的密码不会显示在屏幕上，输完按回车。");
    pw = await askHidden("新密码：");
    if (pw.length >= MIN_PASSWORD_LENGTH && (await askHidden("再输一次：")) !== pw) {
      fail("两次输入的不一样，没有修改。");
      return 1;
    }
  } else {
    pw = await readFirstLine();
  }
  if (pw.length < MIN_PASSWORD_LENGTH) {
    fail(`密码至少 ${MIN_PASSWORD_LENGTH} 个字符，没有修改。`);
    return 1;
  }
  const { had } = await setPassword(paths, pw);
  ok(had ? "已重设密码，已有的登录全部失效。" : "已设置密码。");
  return 0;
}
