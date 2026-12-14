import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, Redirect, Route, Switch, useLocation } from "wouter";
import { readSnapshot } from "../archive";
import { openZipArchive } from "../archive/zip";
import type { AccountSummary, SnapshotChanges } from "../shared/api";
import type { Snapshot } from "../shared/snapshot";
import { DataVersion, errorMessage, type Loaded, StartImport, uploadSnapshot, useApi } from "./api";
import { Deltas, ErrorBox, Loading } from "./components";
import { formatCount } from "./format";
import { ChangesPage } from "./pages/Changes";
import { OverviewPage } from "./pages/Overview";
import { RelationsPage } from "./pages/Relations";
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

/** 账号列表：侧边栏和各页面共用一份。 */
const Accounts = createContext<Loaded<AccountSummary[]>>({ status: "loading" });

export function App() {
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
  const [location, navigate] = useLocation();
  const currentId = /^\/accounts\/([^/]+)/.exec(location)?.[1];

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

  return (
    <Accounts.Provider value={accounts}>
      <StartImport.Provider value={pickFile}>
        <div className="shell">
          <Sidebar accounts={accounts} currentId={currentId} importing={imp.status === "working"} onImport={pickFile} />
          <main className="main">
            <Switch>
              <Route path="/">
                <Home />
              </Route>
              <Route path="/accounts/:id/users/:userId">{(p) => <UserPage accountId={p.id} userId={p.userId} />}</Route>
              <Route path="/accounts/:id/:section?">{(p) => <AccountRoutes accountId={p.id} section={p.section} />}</Route>
              <Route>
                <ErrorBox message="没有这个页面" />
              </Route>
            </Switch>
          </main>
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

const SECTIONS = [
  { path: "", label: "概览" },
  { path: "/changes", label: "变化" },
  { path: "/followers", label: "Follower", count: "followers" },
  { path: "/following", label: "Following", count: "following" },
] as const;

function Sidebar(props: { accounts: Loaded<AccountSummary[]>; currentId?: string; importing: boolean; onImport: () => void }) {
  const [location] = useLocation();
  const list = props.accounts.status === "ok" ? props.accounts.data : [];
  const current = list.find((a) => a.id === props.currentId);

  return (
    <aside className="sidebar">
      <Link href="/" className="wordmark">
        X Follower
      </Link>

      {list.length > 0 && (
        <nav className="side-section">
          <div className="side-label">账号</div>
          {list.map((a) => (
            <Link key={a.id} href={`/accounts/${a.id}`} className={a.id === props.currentId ? "side-account active" : "side-account"}>
              <span className="avatar">{(a.displayName || a.username).slice(0, 1).toUpperCase()}</span>
              <span className="side-account-text">
                <span className="side-account-name">{a.displayName || a.username}</span>
                <span className="side-account-handle">@{a.username}</span>
              </span>
            </Link>
          ))}
        </nav>
      )}

      {current && (
        <nav className="side-section">
          <div className="side-label">视图</div>
          {SECTIONS.map((s) => {
            const href = `/accounts/${current.id}${s.path}`;
            return (
              <Link key={s.label} href={href} className={location === href ? "side-link active" : "side-link"}>
                <span>{s.label}</span>
                {"count" in s && <span className="side-count">{formatCount(current[s.count])}</span>}
              </Link>
            );
          })}
        </nav>
      )}

      <div className="side-foot">
        <button type="button" className="btn btn-primary btn-block" disabled={props.importing} onClick={props.onImport}>
          {props.importing ? "导入中…" : "导入归档"}
        </button>
        <p className="side-note">只在浏览器里读出 ID 列表上传，私信等内容不离开浏览器。</p>
      </div>
    </aside>
  );
}

function Home() {
  const accounts = useContext(Accounts);
  if (accounts.status === "loading") return <Loading />;
  if (accounts.status === "error") return <ErrorBox message={accounts.message} />;
  if (accounts.data.length > 0) return <Redirect to={`/accounts/${accounts.data[0]!.id}`} replace />;
  return <WelcomePage />;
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
    case "followers":
      return <RelationsPage key="follower" account={account} kind="follower" />;
    case "following":
      return <RelationsPage key="following" account={account} kind="following" />;
    default:
      return <ErrorBox message="没有这个页面" />;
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
    <div className={state.status === "error" ? "toast toast-error" : "toast"} role="status">
      {state.status === "working" && <span>{state.step}</span>}
      {state.status === "error" && <span>{state.message}</span>}
      {state.status === "done" && (
        <div className="toast-body">
          <strong>已导入 @{state.snapshot.account.username}</strong>
          {state.changes.baseline ? (
            <span className="muted">
              基线 · Follower {formatCount(state.changes.follower.total)} · Following {formatCount(state.changes.following.total)}
            </span>
          ) : (
            <span className="muted">
              Follower <Deltas up={state.changes.follower.followed.length} down={state.changes.follower.unfollowed.length} /> · Following{" "}
              <Deltas up={state.changes.following.followed.length} down={state.changes.following.unfollowed.length} />
            </span>
          )}
        </div>
      )}
      {state.status !== "working" && (
        <button type="button" className="btn-text" onClick={onClose}>
          关闭
        </button>
      )}
    </div>
  );
}
