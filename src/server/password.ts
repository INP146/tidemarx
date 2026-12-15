import readline from "node:readline";
import { Writable } from "node:stream";
import { createAuth, hashPassword, MIN_PASSWORD_LENGTH } from "./auth";
import { openDatabase } from "./db";
import { homePaths, resolveHome } from "./paths";

// `npm run password`：设置或重设网页的登录密码（设计见 docs/architecture.md「登录」）。
// 只能在服务器上运行，网页上不能设密码。重设后已有的登录全部失效。服务运行着也可以执行。
// 终端里输入时不回显；不是终端时（管道、脚本）从标准输入读第一行。

const DB_FILE = homePaths(resolveHome()).db;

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

async function main() {
  let password: string;
  if (process.stdin.isTTY) {
    password = await askHidden("新密码：");
    if (password.length >= MIN_PASSWORD_LENGTH && (await askHidden("再输一次：")) !== password) {
      console.error("两次输入的不一样，没有修改。");
      process.exit(1);
    }
  } else {
    password = await readFirstLine();
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`密码至少 ${MIN_PASSWORD_LENGTH} 个字符，没有修改。`);
    process.exit(1);
  }

  process.umask(0o077); // 和服务一样：家目录里的文件只给本用户读写
  const db = openDatabase(DB_FILE);
  try {
    const auth = createAuth(db, { secureCookie: false });
    const had = auth.passwordSet();
    auth.setPasswordHash(await hashPassword(password));
    console.log(had ? `已重设密码（${DB_FILE}），已有的登录全部失效。` : `已设置密码（${DB_FILE}）。`);
  } finally {
    db.close();
  }
}

await main();
