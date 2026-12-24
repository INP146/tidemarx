import { useContext } from "react";
import { Link, Redirect, Route, Switch, useSearch } from "wouter";
import type { AccountSummary, FeedFilter } from "../../shared/api";
import { collectUrl, Empty, ErrorBox, Loading, personUrl } from "../components";
import { AccountsPage } from "../pages/Accounts";
import { ChangesPage } from "../pages/Changes";
import { HomePage } from "../pages/Home";
import { NotificationsPage } from "../pages/Notifications";
import { AccountHeader, OverviewPage } from "../pages/Overview";
import { PersonPage } from "../pages/Person";
import { PostPage } from "../pages/PostPage";
import { RELATION_LISTS, RelationsPage } from "../pages/Relations";
import { SearchPage } from "../pages/Search";
import { StatsPage } from "../pages/Stats";
import { TasksPage } from "../pages/tasks/Tasks";
import { SettingsPage } from "../pages/settings/Settings";
import { WelcomePage } from "../pages/Welcome";
import { Accounts, storesPosts } from "./accountsContext";

/** 内容区的路由。 */
export function Routes() {
  return (
    <Switch>
      <Route path="/">
        <HomeRoute filter="posts" />
      </Route>
      <Route path="/replies">
        <HomeRoute filter="replies" />
      </Route>
      <Route path="/posts/:id">{(p) => <PostPage key={p.id} postId={p.id} />}</Route>
      <Route path="/accounts">
        <AccountsRoute />
      </Route>
      <Route path="/notifications">
        <NotificationsPage />
      </Route>
      <Route path="/search">
        <SearchRoute />
      </Route>
      <Route path="/stats">
        <StatsPage />
      </Route>
      <Route path="/settings">
        <SettingsRoute />
      </Route>
      <Route path="/tasks">
        <TasksPage tab="progress" />
      </Route>
      <Route path="/tasks/history">
        <TasksPage tab="history" />
      </Route>
      {/* 每个人的详情页；被追踪的账号另有概览、变化和名单，也在他的地址下面。 */}
      <Route path="/users/:id">{(p) => <PersonPage key={p.id} userId={p.id} />}</Route>
      <Route path="/users/:id/replies">{(p) => <PersonPage key={p.id} userId={p.id} tab="replies" />}</Route>
      <Route path="/users/:id/media">{(p) => <PersonPage key={p.id} userId={p.id} tab="media" />}</Route>
      <Route path="/users/:id/events">{(p) => <PersonPage key={p.id} userId={p.id} tab="events" />}</Route>
      <Route path="/users/:id/:section">{(p) => <AccountRoutes accountId={p.id} section={p.section} />}</Route>
      {/* 以前的地址。 */}
      <Route path="/accounts/:id/users/:userId">{(p) => <Redirect to={personUrl(p.userId, p.id)} replace />}</Route>
      <Route path="/accounts/:id/:section?">{(p) => <OldAccountUrl accountId={p.id} section={p.section ?? "overview"} />}</Route>
      <Route>
        <ErrorBox message="没有这个页面" />
      </Route>
    </Switch>
  );
}

/** 没有账号存帖子时没有首页，去“账号”。 */
function HomeRoute({ filter }: { filter: FeedFilter }) {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  return accounts.data.some(storesPosts) ? <HomePage filter={filter} /> : <Redirect to="/accounts" replace />;
}

/** 没有账号存帖子时只搜人。 */
function SearchRoute() {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  return <SearchPage hasPosts={accounts.status === "ok" && accounts.data.some(storesPosts)} />;
}

function AccountsRoute() {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  return accounts.data.length > 0 ? <AccountsPage accounts={accounts.data} /> : <WelcomePage />;
}

function SettingsRoute() {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  return <SettingsPage accounts={accounts.data} />;
}

/** 以前的地址带着查询参数（筛选、翻页）跳到新的。 */
function OldAccountUrl({ accountId, section }: { accountId: string; section: string }) {
  const search = useSearch();
  return <Redirect to={`/users/${accountId}/${section}${search && `?${search}`}`} replace />;
}

function AccountRoutes({ accountId, section }: { accountId: string; section: string }) {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  const account = accounts.data.find((a) => a.id === accountId);
  if (!account) return <ErrorBox message="没有在追踪这个账号，所以没有概览、变化和名单。" />;
  if (account.snapshots === 0) return <PendingAccount account={account} />;

  switch (section) {
    case "overview":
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
      <AccountHeader account={account} />
      <Empty>
        还没有快照。在<Link href={collectUrl(account.id)}>采集设置</Link>里打开它的自动采集，第一次采集确认后就是追踪的起点；也可以用“追踪账号”导入它的归档。
      </Empty>
    </>
  );
}
