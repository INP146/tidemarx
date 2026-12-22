import { createContext } from "react";
import type { AccountSummary } from "../../shared/api";
import type { Loaded } from "../api";

/** 被追踪账号的列表：外壳取一次，各页面共用。 */
export const Accounts = createContext<Loaded<AccountSummary[]>>({ status: "loading" });

/** 这个账号存着帖子，或者开着同步。有这样的账号才有首页。 */
export const storesPosts = (a: AccountSummary) => a.posts.enabled || a.posts.stored > 0;
