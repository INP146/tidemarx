import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import type { AccountSummary } from "../../shared/api";
import { RightRail } from "../aside";
import { DataChanged, errorMessage, StartTracking, uploadSnapshot, useApi } from "../api";
import { personUrl } from "../components";
import { ErrorBoundary } from "../errorBoundary";
import { restoreScroll } from "../history";
import { Accounts, storesPosts } from "./accountsContext";
import { useCollapsingTopbar } from "./collapsingTopbar";
import { ImportToast, type ImportState, readZip } from "./importArchive";
import { MobileBars, Sidebar } from "./nav";
import { Routes } from "./routes";
import { TrackAccountDialog } from "./trackAccount";

/** 外壳：左边导航（手机上是顶栏、底部导航和抽屉）、内容区、账号页的右栏，以及追踪账号（按 handle 添加、导入归档）。 */
export function Shell({ onImported }: { onImported: () => void }) {
  const accounts = useApi<AccountSummary[]>("/accounts");
  const [imp, setImp] = useState<ImportState>({ status: "idle" });
  const [tracking, setTracking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const topbar = useRef<HTMLElement>(null);
  const [location, navigate] = useLocation();
  const list = accounts.status === "ok" ? accounts.data : [];
  const personId = /^\/users\/([^/]+)/.exec(location)?.[1];
  const tracked = list.find((a) => a.id === personId);

  // 帖子的页（首页、单帖）主栏也是 600px，右栏空着。
  const threeColumns = personId !== undefined || location === "/" || location === "/replies" || location === "/search" || location.startsWith("/posts/");
  const hasPosts = list.some(storesPosts);

  // 还没有快照的账号（按 handle 添加、等第一次采集）没有可放进右栏的东西。
  const aside = tracked && tracked.snapshots > 0 ? tracked : undefined;

  // 内容区自己滚动：换页时回到顶部，后退、前进时回到离开时的位置。
  useEffect(() => (content.current ? restoreScroll(content.current) : undefined), [location]);

  useCollapsingTopbar(content, shell, topbar);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setImp({ status: "working", step: `正在读取 ${file.name}…` });
      const snapshot = await readZip(file);
      setImp({ status: "working", step: `正在导入 @${snapshot.account.username}…` });
      const result = await uploadSnapshot(snapshot);
      setImp({ status: "done", snapshot, result });
      onImported();
      navigate(`/users/${snapshot.account.id}/overview`);
    } catch (e) {
      setImp({ status: "error", message: errorMessage(e) });
    }
  };
  const pickFile = useCallback(() => fileInput.current?.click(), []);
  const startTracking = useCallback(() => setTracking(true), []);
  const closeToast = useCallback(() => setImp({ status: "idle" }), []);
  const importing = imp.status === "working";

  return (
    <Accounts.Provider value={accounts}>
      <DataChanged.Provider value={onImported}>
        <StartTracking.Provider value={startTracking}>
          {/* 详情页、账号的各页和帖子的页是三栏（右栏见 ../aside.tsx，没有内容可放时空着），其余是两栏；
              两种主区总宽一样，换页时主栏不跳。 */}
          <div ref={shell} className={threeColumns ? "x-shell has-aside" : "x-shell"}>
            <Sidebar importing={importing} onTrack={startTracking} hasPosts={hasPosts} />
            <MobileBars importing={importing} onTrack={startTracking} hasPosts={hasPosts} topbar={topbar} />
            <main className="x-content" ref={content}>
              {/* 某一页出错时导航还能用，换一页就恢复。 */}
              <ErrorBoundary resetKey={location}>
                <Routes />
              </ErrorBoundary>
            </main>
            {aside ? (
              <ErrorBoundary resetKey={location} className="x-right-rail">
                <RightRail account={aside} onChangesPage={location.endsWith("/changes")} />
              </ErrorBoundary>
            ) : (
              threeColumns && <div className="x-right-rail" />
            )}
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
          <TrackAccountDialog
            open={tracking}
            onOpenChange={setTracking}
            importing={importing}
            onImport={pickFile}
            onAdded={(account) => {
              setTracking(false);
              onImported();
              // 从设置页添加的留在设置页，接着设置它的采集；别处添加的去它的详情页。
              if (location !== "/settings") navigate(personUrl(account.id));
            }}
          />
          <ImportToast state={imp} onClose={closeToast} />
        </StartTracking.Provider>
      </DataChanged.Provider>
    </Accounts.Provider>
  );
}
