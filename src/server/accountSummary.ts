import type { AccountSummary } from "../shared/api";
import { type Account, allAccounts, getAccount } from "./accounts";
import type { DB } from "./db";
import { followSummary } from "./follows/store";
import { postSummary } from "./posts/read";

/** 被追踪的账号和各类数据的概况，在这里拼到一起：各类之间不互相引用（docs/modules.md）。 */
export function listAccounts(db: DB): AccountSummary[] {
  return allAccounts(db).map((a) => summarize(db, a));
}

/** 一个被追踪账号的概况；没在追踪为空。 */
export function accountSummary(db: DB, accountId: string): AccountSummary | undefined {
  const account = getAccount(db, accountId);
  return account && summarize(db, account);
}

const summarize = (db: DB, a: Account): AccountSummary => ({ ...a, ...followSummary(db, a.id), posts: postSummary(db, a.id) });
