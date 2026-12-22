import type { DB } from "./db";

// 被追踪的账号：各类数据（关注，以后有帖子）共用，不属于其中任何一类（docs/modules.md）。

export interface Account {
  id: string;
  username: string;
  displayName: string;
}

export function accountExists(db: DB, accountId: string): boolean {
  return db.prepare("SELECT 1 FROM accounts WHERE account_id = ?").get(accountId) !== undefined;
}

export function getAccount(db: DB, accountId: string): Account | undefined {
  return db.prepare("SELECT account_id AS id, username, display_name AS displayName FROM accounts WHERE account_id = ?").get(accountId) as Account | undefined;
}

export const countAccounts = (db: DB) => db.prepare("SELECT COUNT(*) FROM accounts").pluck().get() as number;

export function allAccounts(db: DB): Account[] {
  return db.prepare("SELECT account_id AS id, username, display_name AS displayName FROM accounts ORDER BY username").all() as Account[];
}

/** 记下一个账号；已经有了就更新它的 handle 和名字。 */
export function saveAccount(db: DB, account: Account): void {
  db.prepare(
    `INSERT INTO accounts (account_id, username, display_name) VALUES (?, ?, ?)
     ON CONFLICT (account_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name`,
  ).run(account.id, account.username, account.displayName);
}

/** 删掉账号这一行。它的各类数据和采集记录由调用方先确认、先删；还有引用时外键会拒绝。 */
export function deleteAccountRow(db: DB, accountId: string): void {
  db.prepare("DELETE FROM accounts WHERE account_id = ?").run(accountId);
}
