import { createContext } from "react";
import type { AccountSummary } from "../../shared/api";
import type { Loaded } from "../api";

/** 被追踪账号的列表：外壳取一次，各页面共用。 */
export const Accounts = createContext<Loaded<AccountSummary[]>>({ status: "loading" });
