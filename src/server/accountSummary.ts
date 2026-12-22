import type { AccountSummary } from "../shared/api";
import { allAccounts } from "./accounts";
import type { DB } from "./db";
import { followSummary } from "./follows/store";

/** 被追踪的账号和各类数据的概况，在这里拼到一起：各类之间不互相引用（docs/modules.md）。 */
export function listAccounts(db: DB): AccountSummary[] {
  return allAccounts(db).map((a) => ({ ...a, ...followSummary(db, a.id) }));
}
