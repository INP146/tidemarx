import type { DB } from "./db";
import { currentHandle } from "./handles";

// 被追踪的账号：各类数据（关注，以后有帖子）共用，不属于其中任何一类（docs/modules.md）。
// 这里只管“我们在追踪他”；他叫什么在 profiles 和 handle_observations，和别的人一样。
// 停止追踪的账号留着这一行：数据还在，只是不再采集。

export interface Account {
  id: string;
  username: string;
  displayName: string;
  /** 什么时候开始追踪的；0.1.2 以前添加、又没有任何快照和采集记录的不知道，为空。 */
  addedAt: string | null;
  /** 什么时候停止追踪的；还在追踪为空。 */
  stoppedAt: string | null;
}

// 账号总是带着 handle 进来的（归档里有，按 handle 添加时查过），所以 username 不会为空。
const SELECT = `
  SELECT a.account_id AS id, ${currentHandle("a.account_id")} AS username, COALESCE(p.display_name, '') AS displayName,
         a.added_at AS addedAt, a.stopped_at AS stoppedAt
  FROM accounts a LEFT JOIN profiles p ON p.user_id = a.account_id`;

/** 有没有这个账号的数据，包括已经停止追踪的。 */
export function accountExists(db: DB, accountId: string): boolean {
  return db.prepare("SELECT 1 FROM accounts WHERE account_id = ?").get(accountId) !== undefined;
}

/** 现在是不是在追踪（停止了的不算）。 */
export function isTracked(db: DB, accountId: string): boolean {
  return db.prepare("SELECT 1 FROM accounts WHERE account_id = ? AND stopped_at IS NULL").get(accountId) !== undefined;
}

export function getAccount(db: DB, accountId: string): Account | undefined {
  return db.prepare(`${SELECT} WHERE a.account_id = ?`).get(accountId) as Account | undefined;
}

export function countAccounts(db: DB): { tracked: number; stopped: number } {
  return db.prepare("SELECT COUNT(*) - COUNT(stopped_at) AS tracked, COUNT(stopped_at) AS stopped FROM accounts").get() as { tracked: number; stopped: number };
}

export function allAccounts(db: DB): Account[] {
  return db.prepare(`${SELECT} ORDER BY username`).all() as Account[];
}

/** 记下一个账号；已经有了就不动（停止追踪的也不会因此恢复）。名字由调用方另外记进资料。 */
export function saveAccount(db: DB, accountId: string, at: string): void {
  db.prepare("INSERT INTO accounts (account_id, added_at) VALUES (?, ?) ON CONFLICT (account_id) DO NOTHING").run(accountId, at);
}

/** 停止追踪（给出时间）或恢复（空）。自动采集由调用方关。 */
export function setStoppedAt(db: DB, accountId: string, at: string | null): void {
  db.prepare("UPDATE accounts SET stopped_at = ? WHERE account_id = ?").run(at, accountId);
}

/** 删掉账号这一行。它的各类数据和采集记录由调用方先确认、先删；还有引用时外键会拒绝。 */
export function deleteAccountRow(db: DB, accountId: string): void {
  db.prepare("DELETE FROM accounts WHERE account_id = ?").run(accountId);
}
