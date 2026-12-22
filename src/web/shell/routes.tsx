import { createContext, useContext } from "react";
import { Link, Redirect, Route, Switch } from "wouter";
import type { AccountSummary } from "../../shared/api";
import type { Loaded } from "../api";
import { Empty, ErrorBox, Header, Loading } from "../components";
import { ChangesPage } from "../pages/Changes";
import { OverviewPage } from "../pages/Overview";
import { RELATION_LISTS, RelationsPage } from "../pages/Relations";
import { TasksPage } from "../pages/Tasks";
import { UserPage } from "../pages/User";
import { SettingsPage } from "../pages/settings/Settings";
import { WelcomePage } from "../pages/Welcome";
import { AccountName } from "../profiles";

/** 账号列表：外壳和各页面共用一份。 */
export const Accounts = createContext<Loaded<AccountSummary[]>>({ status: "loading" });

/** 内容区的路由。 */
export function Routes() {
  return (
    <Switch>
      <Route path="/">
        <Home />
      </Route>
      <Route path="/settings">
        <SettingsRoute />
      </Route>
      <Route path="/tasks">
        <TasksPage />
      </Route>
      <Route path="/accounts/:id/users/:userId">{(p) => <UserPage accountId={p.id} userId={p.userId} />}</Route>
      <Route path="/accounts/:id/:section?">{(p) => <AccountRoutes accountId={p.id} section={p.section} />}</Route>
      <Route>
        <ErrorBox message="没有这个页面" />
      </Route>
    </Switch>
  );
}

function Home() {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  if (accounts.data.length > 0) return <Redirect to={`/accounts/${accounts.data[0]!.id}`} replace />;
  return <WelcomePage />;
}

function SettingsRoute() {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  return <SettingsPage accounts={accounts.data} />;
}

function AccountRoutes({ accountId, section }: { accountId: string; section?: string }) {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  const account = accounts.data.find((a) => a.id === accountId);
  if (!account) return <ErrorBox message={`没有这个账号：${accountId}`} />;
  if (account.snapshots === 0) return <PendingAccount account={account} />;

  switch (section) {
    case undefined:
      return <OverviewPage account={account} />;
    case "changes":
      return <ChangesPage account={account} />;
    default: {
      const list = RELATION_LISTS.find((l) => l.path === section);
      if (!list) return <ErrorBox message="没有这个页面" />;
      return <RelationsPage key={list.list} account={account} list={list.list} />;
    }
  }
}

/** 按 handle 添加、还没有任何快照的账号：等第一次采集（或导入它的归档）作为起点。 */
function PendingAccount({ account }: { account: AccountSummary }) {
  return (
    <>
      <Header title={<AccountName userId={account.id} name={account.displayName || account.username} />} subtitle={`@${account.username}`} />
      <Empty>
        还没有快照。在<Link href="/settings">设置</Link>里打开它的自动采集，第一次采集确认后就是追踪的起点；也可以用“追踪账号”导入它的归档。
      </Empty>
    </>
  );
}
