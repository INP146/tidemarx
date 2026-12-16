import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useRef, useState } from "react";
import { FiBell, FiCheck, FiHome, FiList, FiLogOut, FiMoreHorizontal, FiSettings, FiUpload, FiUsers, FiX } from "react-icons/fi";
import { Link, Redirect, Route, Switch, useLocation } from "wouter";
import { readSnapshot } from "../archive";
import { openZipArchive } from "../archive/zip";
import type { AccountSummary, SnapshotChanges } from "../shared/api";
import type { Snapshot } from "../shared/snapshot";
import { RightRail } from "./aside";
import { DataVersion, errorMessage, getAuthStatus, type Loaded, logout, onUnauthorized, StartImport, uploadSnapshot, useApi } from "./api";
import { Avatar, Deltas, ErrorBox, Loading } from "./components";
import { Logo } from "./logo";
import { formatCount } from "./format";
import { restoreScroll } from "./history";
import { ChangesPage } from "./pages/Changes";
import { LoginPage } from "./pages/Login";
import { OverviewPage } from "./pages/Overview";
import { RELATION_LISTS, RelationsPage } from "./pages/Relations";
import { SettingsPage } from "./pages/Settings";
import { TasksPage } from "./pages/Tasks";
import { UserPage } from "./pages/User";
import { WelcomePage } from "./pages/Welcome";

type ImportState =
  | { status: "idle" }
  | { status: "working"; step: string }
  | { status: "done"; snapshot: Snapshot; changes: SnapshotChanges }
  | { status: "error"; message: string };

async function readZip(file: File): Promise<Snapshot> {
  const zip = await openZipArchive(file);
  try {
    return await readSnapshot(zip);
  } finally {
    await zip.close();
  }
}

/** 账号列表：外壳和各页面共用一份。 */
const Accounts = createContext<Loaded<AccountSummary[]>>({ status: "loading" });

type AuthState = { status: "loading" } | { status: "in" } | { status: "out"; passwordSet: boolean } | { status: "error"; message: string };

export function App() {
  const [auth, setAuth] = useState<AuthState>({ status: "loading" });
  const check = useCallback(
    () =>
      getAuthStatus().then(
        (s) => setAuth(s.authenticated ? { status: "in" } : { status: "out", passwordSet: s.passwordSet }),
        (e: unknown) => setAuth({ status: "error", message: errorMessage(e) }),
      ),
    [],
  );
  // 先问一次有没有登录；之后任何接口说“没登录”（会话过期、退出、改了密码）就回到登录页。
  useEffect(() => {
    void check();
    return onUnauthorized(() => void check());
  }, [check]);

  if (auth.status === "loading") return null;
  if (auth.status === "error") {
    return (
      <main className="x-login">
        <ErrorBox message={auth.message} />
      </main>
    );
  }
  if (auth.status === "out") return <LoginPage passwordSet={auth.passwordSet} onLoggedIn={() => setAuth({ status: "in" })} />;
  return <SignedIn />;
}

function SignedIn() {
  const [version, setVersion] = useState(0);
  return (
    <DataVersion.Provider value={version}>
      <Shell onImported={() => setVersion((v) => v + 1)} />
    </DataVersion.Provider>
  );
}

function Shell({ onImported }: { onImported: () => void }) {
  const accounts = useApi<AccountSummary[]>("/accounts");
  const [imp, setImp] = useState<ImportState>({ status: "idle" });
  const fileInput = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const topbar = useRef<HTMLElement>(null);
  const [location, navigate] = useLocation();
  const list = accounts.status === "ok" ? accounts.data : [];
  const currentId = /^\/accounts\/([^/]+)/.exec(location)?.[1];
  // 设置页和任务页不属于某个账号：导航和账号切换沿用最近看过的账号（没看过就用第一个）。
  const lastId = useRef<string | undefined>(undefined);
  if (currentId) lastId.current = currentId;
  const current = currentId
    ? list.find((a) => a.id === currentId)
    : location === "/settings" || location === "/tasks"
      ? (list.find((a) => a.id === lastId.current) ?? list[0])
      : undefined;

  const aside = currentId ? current : undefined;

  // 内容区自己滚动：换页时回到顶部，后退、前进时回到离开时的位置。
  useEffect(() => (content.current ? restoreScroll(content.current) : undefined), [location]);

  // 手机上往下翻时顶栏跟着收起、往回翻时露出来（照 X 手机版）。顶栏和标题栏都浮在内容上面，
  // 只用 transform 挪动，内容区的尺寸不变，所以收起时内容不跳。收起的量记在 --bar-collapse 上，
  // 只有手机样式用它；宽屏没有顶栏，高度是 0，量也就一直是 0。
  // 停在半路（手指松开、惯性也停了）时不留半截：没完全展开就收回去，收起到一半也照样收起。
  useEffect(() => {
    const el = content.current;
    const root = shell.current;
    if (!el || !root) return;
    let last = Math.max(0, el.scrollTop);
    let collapse = 0;
    let touching = false;
    let idle: ReturnType<typeof setTimeout> | undefined;

    // 只收起顶栏本身，留下刘海屏的安全区（顶栏的上内边距）。
    const maxCollapse = () => {
      const bar = topbar.current;
      return bar ? bar.offsetHeight - parseFloat(getComputedStyle(bar).paddingTop) : 0;
    };
    const apply = (next: number, max: number) => {
      if (next === collapse) return;
      collapse = next;
      root.style.setProperty("--bar-collapse", `${collapse}px`);
      // 顶栏里的图标随收起淡出，免得收起后在安全区里露出半截。
      root.style.setProperty("--bar-progress", String(max > 0 ? collapse / max : 0));
    };
    const snap = () => {
      const max = maxCollapse();
      if (collapse <= 0 || collapse >= max) return;
      const top = Math.max(0, el.scrollTop);
      if (top < max) {
        // 离顶部不到一个顶栏高时，收起量已经顶到“不超过翻过的距离”，只挪顶栏会在标题栏原位置空出一条：
        // 把内容顺势滚到刚好收起（顶栏由 onScroll 跟着收）；内容不够长、滚不到就回到顶部，完全展开。
        const reachable = el.scrollHeight - el.clientHeight >= max;
        el.scrollTo({ top: reachable ? max : 0, behavior: "smooth" });
        return;
      }
      root.classList.add("is-bar-snapping");
      apply(max, max);
    };
    const waitForIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        if (!touching) snap();
      }, 120);
    };

    const onScroll = () => {
      root.classList.remove("is-bar-snapping");
      const top = Math.max(0, el.scrollTop);
      const max = maxCollapse();
      // 不超过已经翻过的距离：回到顶部时一定完全露出来。
      apply(Math.min(Math.max(0, collapse + top - last), max, top), max);
      last = top;
      waitForIdle();
    };
    const onTouchStart = () => {
      touching = true;
      clearTimeout(idle);
    };
    // 松开后若有惯性，滚动会继续触发 onScroll，等它停了再收。
    const onTouchEnd = () => {
      touching = false;
      waitForIdle();
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      clearTimeout(idle);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, []);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setImp({ status: "working", step: `正在读取 ${file.name}…` });
      const snapshot = await readZip(file);
      setImp({ status: "working", step: `正在导入 @${snapshot.account.username}…` });
      const changes = await uploadSnapshot(snapshot);
      setImp({ status: "done", snapshot, changes });
      onImported();
      navigate(`/accounts/${snapshot.account.id}`);
    } catch (e) {
      setImp({ status: "error", message: errorMessage(e) });
    }
  };
  const pickFile = useCallback(() => fileInput.current?.click(), []);
  const closeToast = useCallback(() => setImp({ status: "idle" }), []);
  const importing = imp.status === "working";

  return (
    <Accounts.Provider value={accounts}>
      <StartImport.Provider value={pickFile}>
        {/* 账号相关的页面是三栏（右栏见 aside.tsx），任务、设置等是两栏；两种主区总宽一样，换页时主栏不跳。 */}
        <div ref={shell} className={aside ? "x-shell has-aside" : "x-shell"}>
          <Sidebar accounts={list} current={current} importing={importing} onImport={pickFile} />
          <MobileBars accounts={list} current={current} importing={importing} onImport={pickFile} topbar={topbar} />
          <main className="x-content" ref={content}>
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
          </main>
          {aside && <RightRail account={aside} onChangesPage={/^\/accounts\/[^/]+\/changes$/.test(location)} />}
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <ImportToast state={imp} onClose={closeToast} />
      </StartImport.Provider>
    </Accounts.Provider>
  );
}

interface NavProps {
  accounts: AccountSummary[];
  current?: AccountSummary;
  importing: boolean;
  onImport: () => void;
}

/** 导航：当前账号下的几个视图，加上和账号无关的任务和设置。 */
function useSections(current?: AccountSummary) {
  const [location] = useLocation();
  const base = current && `/accounts/${current.id}`;
  const sections: { href: string; label: string; icon: ReactNode; also?: string[] }[] =
    current && base
      ? [
          { href: base, label: "概览", icon: <FiHome /> },
          { href: `${base}/changes`, label: "变化", icon: <FiBell /> },
          // 列表：关注者、正在关注、互关三个 tab 都算在这一项里，点进去先看关注者。
          { href: `${base}/followers`, label: "列表", icon: <FiUsers />, also: RELATION_LISTS.map((l) => `${base}/${l.path}`) },
        ]
      : [];
  sections.push({ href: "/tasks", label: "任务", icon: <FiList /> });
  sections.push({ href: "/settings", label: "设置", icon: <FiSettings /> });
  return sections.map(({ also, ...s }) => ({ ...s, active: location === s.href || (also?.includes(location) ?? false) }));
}

const displayName = (a: AccountSummary) => a.displayName || a.username;

function Sidebar({ accounts, current, importing, onImport }: NavProps) {
  const sections = useSections(current);
  const [menuOpen, setMenuOpen] = useState(false);
  const [location] = useLocation();
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => setMenuOpen(false), [location]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  return (
    <aside className="x-left-rail">
      <div className="x-sidebar">
        <Link href="/" className="x-logo" aria-label="Tidemarx 首页">
          <Logo />
        </Link>
        <nav className="x-nav" aria-label="主导航">
          {sections.map((s) => (
            <Link key={s.href} href={s.href} className={s.active ? "x-nav-item is-active" : "x-nav-item"} title={s.label}>
              {s.icon}
              <span>{s.label}</span>
            </Link>
          ))}
        </nav>
        <button type="button" className="x-post-button" disabled={importing} onClick={onImport} title="导入归档">
          <FiUpload />
          <span>{importing ? "导入中…" : "导入归档"}</span>
        </button>
        <p className="x-side-note">导入时只在浏览器里读出 ID 列表上传，私信等内容不离开浏览器。</p>

        {current && (
          <div className="x-account-wrap" ref={menu}>
            {menuOpen && (
              <div className="x-menu">
                <AccountMenu accounts={accounts} current={current} onImport={onImport} />
              </div>
            )}
            <button type="button" className="x-account" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}>
              <Avatar name={displayName(current)} />
              <span className="x-account-copy">
                <strong>{displayName(current)}</strong>
                <span>@{current.username}</span>
              </span>
              <FiMoreHorizontal className="x-account-more" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

/** 切换账号，或者导入另一份归档（侧边栏菜单和手机抽屉共用）。 */
function AccountMenu({ accounts, current, onImport }: { accounts: AccountSummary[]; current?: AccountSummary; onImport: () => void }) {
  return (
    <>
      {accounts.map((a) => (
        <Link key={a.id} href={`/accounts/${a.id}`} className="x-menu-item">
          <Avatar name={displayName(a)} />
          <span className="x-account-copy">
            <strong>{displayName(a)}</strong>
            <span>@{a.username}</span>
          </span>
          {a.id === current?.id ? <FiCheck /> : <span />}
        </Link>
      ))}
      <div className="x-menu-sep" />
      <button type="button" className="x-menu-action" onClick={onImport}>
        导入一份归档
      </button>
      <button type="button" className="x-menu-action" onClick={() => logout().catch((e: unknown) => alert(errorMessage(e)))}>
        退出登录
      </button>
    </>
  );
}

/** 手机上：顶栏（头像打开抽屉：当前账号、带文字的导航、导入、切换账号、退出登录）+ 底部导航。 */
function MobileBars({ accounts, current, importing, onImport, topbar }: NavProps & { topbar: RefObject<HTMLElement | null> }) {
  const sections = useSections(current);
  const [drawer, setDrawer] = useState(false);
  const [location] = useLocation();

  useEffect(() => setDrawer(false), [location]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  return (
    <>
      <header className="x-mobile-topbar" ref={topbar}>
        {current ? (
          <button type="button" className="x-icon-button" onClick={() => setDrawer(true)} aria-label="打开侧栏" aria-expanded={drawer}>
            <Avatar name={displayName(current)} size={32} />
          </button>
        ) : (
          <span />
        )}
        <Link href="/" className="x-logo" aria-label="Tidemarx 首页">
          <Logo />
        </Link>
        <span />
      </header>

      {sections.length > 0 && (
        <nav className="x-mobile-bottom-nav" aria-label="主导航">
          {sections.map((s) => (
            <Link
              key={s.href}
              href={s.href}
              className={s.active ? "x-mobile-bottom-item is-active" : "x-mobile-bottom-item"}
              aria-label={s.label}
              aria-current={s.active ? "page" : undefined}
            >
              {s.icon}
            </Link>
          ))}
        </nav>
      )}

      {drawer && (
        <div className="x-drawer-layer">
          <button type="button" className="x-drawer-backdrop" onClick={() => setDrawer(false)} aria-label="关闭侧栏" />
          <aside className="x-drawer" role="dialog" aria-modal="true" aria-label="侧栏">
            <div className="x-drawer-head">
              {current ? <Avatar name={displayName(current)} size={48} /> : <span />}
              <button autoFocus type="button" className="x-icon-button" onClick={() => setDrawer(false)} aria-label="关闭侧栏" title="关闭">
                <FiX />
              </button>
            </div>
            {current && (
              <div className="x-drawer-identity">
                <strong>{displayName(current)}</strong>
                <span>@{current.username}</span>
                <small>
                  <Link href={`/accounts/${current.id}/following`}>
                    <b>{formatCount(current.following)}</b> 正在关注
                  </Link>
                  <Link href={`/accounts/${current.id}/followers`}>
                    <b>{formatCount(current.followers)}</b> 关注者
                  </Link>
                </small>
              </div>
            )}
            <nav className="x-drawer-nav" aria-label="侧栏导航">
              {sections.map((s) => (
                <Link key={s.href} href={s.href} aria-current={s.active ? "page" : undefined}>
                  {s.icon}
                  <span>{s.label}</span>
                </Link>
              ))}
            </nav>
            <button type="button" className="x-post-button" disabled={importing} onClick={onImport}>
              <FiUpload />
              <span>{importing ? "导入中…" : "导入归档"}</span>
            </button>
            {accounts.length > 1 && (
              <div className="x-drawer-accounts">
                <h2>切换账号</h2>
                {accounts.map((a) => (
                  <Link key={a.id} href={`/accounts/${a.id}`} className="x-menu-item">
                    <Avatar name={displayName(a)} />
                    <span className="x-account-copy">
                      <strong>{displayName(a)}</strong>
                      <span>@{a.username}</span>
                    </span>
                    {a.id === current?.id ? <FiCheck /> : <span />}
                  </Link>
                ))}
              </div>
            )}
            <button type="button" className="x-drawer-logout" onClick={() => logout().catch((e: unknown) => alert(errorMessage(e)))}>
              <FiLogOut />
              <span>退出登录</span>
            </button>
          </aside>
        </div>
      )}
    </>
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

function ImportToast({ state, onClose }: { state: ImportState; onClose: () => void }) {
  // 成功的提示几秒后自动收起；出错的留着，直到用户关掉。
  useEffect(() => {
    if (state.status !== "done") return;
    const timer = setTimeout(onClose, 8000);
    return () => clearTimeout(timer);
  }, [state, onClose]);

  if (state.status === "idle") return null;
  return (
    <div className={state.status === "error" ? "x-toast x-toast-error" : "x-toast"} role="status">
      {state.status === "working" && <span>{state.step}</span>}
      {state.status === "error" && <span>{state.message}</span>}
      {state.status === "done" && (
        <div className="x-toast-body">
          <strong>已导入 @{state.snapshot.account.username}</strong>
          {state.changes.baseline ? (
            <span className="muted">
              基线 · 关注者 {formatCount(state.changes.follower.total)} · 正在关注 {formatCount(state.changes.following.total)}
            </span>
          ) : (
            <span className="muted">
              关注者 <Deltas up={state.changes.follower.followed.length} down={state.changes.follower.unfollowed.length} /> · 正在关注{" "}
              <Deltas up={state.changes.following.followed.length} down={state.changes.following.unfollowed.length} />
            </span>
          )}
        </div>
      )}
      {state.status !== "working" && (
        <button type="button" onClick={onClose}>
          关闭
        </button>
      )}
    </div>
  );
}
