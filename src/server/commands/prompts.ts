import * as p from "@clack/prompts";
import { MIN_PASSWORD_LENGTH } from "../auth";

// 命令里的交互提示（@clack/prompts），setup 和 password 共用，样式见 docs/install.md“命令的输出”。只在终端里用。

/** 用户按了 Ctrl-C 或 Esc。 */
export class Cancelled extends Error {}

/** clack 的提示在取消时返回取消标记，统一变成异常。 */
export function answered<T>(value: T | symbol): Exclude<T, symbol> {
  if (p.isCancel(value)) throw new Cancelled();
  return value as Exclude<T, symbol>;
}

let configured = false;
/** clack 的提示文字换成中文。 */
export function configurePrompts() {
  if (configured) return;
  configured = true;
  p.updateSettings({ messages: { cancel: "已取消", error: "出错了" } });
}

/** 问新密码：至少 MIN_PASSWORD_LENGTH 个字符，输两次，不显示。 */
export async function askNewPassword(had: boolean): Promise<string> {
  const pw = answered(
    await p.password({
      message: had ? "新的登录密码" : "设置网页的登录密码",
      mask: "•",
      validate: (v) => ((v ?? "").length < MIN_PASSWORD_LENGTH ? `至少 ${MIN_PASSWORD_LENGTH} 个字符` : undefined),
    }),
  );
  answered(
    await p.password({
      message: "再输一次",
      mask: "•",
      clearOnError: true,
      validate: (v) => (v !== pw ? "两次输入的不一样" : undefined),
    }),
  );
  return pw;
}
