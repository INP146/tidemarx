import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import type { AccountSummary } from "../../shared/api";
import { RightRail } from "../aside";
import { DataChanged, errorMessage, StartImport, uploadSnapshot, useApi } from "../api";
import { restoreScroll } from "../history";
import { useCollapsingTopbar } from "./collapsingTopbar";
import { ImportToast, type ImportState, readZip } from "./importArchive";
import { MobileBars, Sidebar } from "./nav";
import { Accounts, Routes } from "./routes";

/** 外壳：左边导航（手机上是顶栏、底部导航和抽屉）、内容区、账号页的右栏，以及导入归档。 */
export function Shell({ onImported }: { onImported: () => void }) {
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

  // 还没有快照的账号（按 handle 添加、等第一次采集）没有可放进右栏的东西。
  const aside = currentId && current && current.snapshots > 0 ? current : undefined;

  // 内容区自己滚动：换页时回到顶部，后退、前进时回到离开时的位置。
  useEffect(() => (content.current ? restoreScroll(content.current) : undefined), [location]);

  useCollapsingTopbar(content, shell, topbar);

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
      <DataChanged.Provider value={onImported}>
        <StartImport.Provider value={pickFile}>
          {/* 账号相关的页面是三栏（右栏见 ../aside.tsx），任务、设置等是两栏；两种主区总宽一样，换页时主栏不跳。 */}
          <div ref={shell} className={aside ? "x-shell has-aside" : "x-shell"}>
            <Sidebar accounts={list} current={current} importing={importing} onImport={pickFile} />
            <MobileBars accounts={list} current={current} importing={importing} onImport={pickFile} topbar={topbar} />
            <main className="x-content" ref={content}>
              <Routes />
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
      </DataChanged.Provider>
    </Accounts.Provider>
  );
}
