import { AlertDialog } from "@base-ui/react/alert-dialog";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { FiArrowUpCircle } from "react-icons/fi";
import Markdown from "react-markdown";
import { Link, useLocation } from "wouter";
import { type UpdateStatus, versionLabel } from "../shared/update";
import { getJson } from "./api";
import { formatDate } from "./format";

// 有新版本时告诉用户（设计见 docs/install.md“更新与回退”）：服务查到新版本以后，第一次打开网站弹一个窗口，
// 之后标题栏右边一直挂着“有新版本”，点了去设置页更新。
// 弹过哪个版本记在这个浏览器里（localStorage）：只是“别再弹”的提示，不值得为它改库；换个设备会再弹一次。

const ANNOUNCED_KEY = "tidemarx.updateAnnounced";

function readAnnounced(): string | null {
  try {
    return localStorage.getItem(ANNOUNCED_KEY);
  } catch {
    return null;
  }
}

function markAnnounced(version: string) {
  try {
    localStorage.setItem(ANNOUNCED_KEY, version);
  } catch {
    // 存不住（隐私模式等）就下次再弹一次。
  }
}

/**
 * 发布说明（GitHub Release 的正文，Markdown）。react-markdown 不认里面的 HTML（原样当文字），不会插进页面；
 * 链接在新标签页打开。弹窗和设置页的“版本”共用。
 */
export function ReleaseNotes({ markdown }: { markdown: string }) {
  return (
    <div className="x-update-notes">
      <Markdown
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {markdown}
      </Markdown>
    </div>
  );
}

/** 有可以装的新版本（没有正在装、装好了等重启）时返回它。 */
export function pendingUpdate(status: UpdateStatus | null) {
  if (!status?.available) return null;
  return status.state.kind === "idle" || status.state.kind === "failed" ? status.available : null;
}

const UpdateStatusContext = createContext<{
  status: UpdateStatus | null;
  set: (s: UpdateStatus) => void;
}>({ status: null, set: () => {} });

/** 更新状态：标题栏的提示、弹窗和设置页的“版本”共用这一份（设置页检查、安装后，提示跟着变）。 */
export const useUpdateStatus = () => useContext(UpdateStatusContext);

/** 打开网站时取一次更新状态；查到的新版本在这个浏览器里还没弹过，就弹窗。 */
export function UpdateStatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [announce, setAnnounce] = useState(false);
  useEffect(() => {
    getJson<UpdateStatus>("/update").then(
      (s) => {
        setStatus(s);
        // 只看打开网站时的这一次：在设置页手动检查查到的不弹（页面上已经显示了）。
        const pending = pendingUpdate(s);
        if (pending && readAnnounced() !== pending.version) {
          markAnnounced(pending.version);
          setAnnounce(true);
        }
      },
      // 取不到不影响别的页面；设置页自己会显示错误。
      () => {},
    );
  }, []);
  const value = useMemo(() => ({ status, set: setStatus }), [status]);
  return (
    <UpdateStatusContext.Provider value={value}>
      {children}
      <UpdateAnnouncement open={announce} onOpenChange={setAnnounce} />
    </UpdateStatusContext.Provider>
  );
}

/** 标题栏右边的“有新版本”，点了去设置页。 */
export function UpdateBadge() {
  const { status } = useUpdateStatus();
  const [location] = useLocation();
  const pending = pendingUpdate(status);
  // 设置页本身就显示着它。
  if (!pending || location === "/settings") return null;
  return (
    <Link href="/settings" className="x-update-badge" title={`有新版本 ${versionLabel(pending.version)}，去设置页更新`}>
      <FiArrowUpCircle aria-hidden />
      <span>
        有新版本
        <span className="x-update-badge-version"> {versionLabel(pending.version)}</span>
      </span>
    </Link>
  );
}

function UpdateAnnouncement({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { status } = useUpdateStatus();
  const [, navigate] = useLocation();
  const pending = pendingUpdate(status);
  if (!status?.current || !pending) return null;
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="x-dialog-backdrop" />
        <AlertDialog.Popup className="x-dialog">
          <AlertDialog.Title className="x-dialog-title">有新版本 {versionLabel(pending.version)}</AlertDialog.Title>
          <AlertDialog.Description className="muted" render={<div />}>
            <p>
              正在运行的是 {versionLabel(status.current)}
              {pending.publishedAt && `，新版本发布于 ${formatDate(pending.publishedAt)}`}
              。在设置页的“版本”里更新，或者以后再说（右上角会一直提示）。
            </p>
          </AlertDialog.Description>
          {pending.notes && <ReleaseNotes markdown={pending.notes} />}
          <div className="x-dialog-actions">
            <AlertDialog.Close className="x-outline-button">以后再说</AlertDialog.Close>
            <button
              type="button"
              className="x-solid-button"
              onClick={() => {
                onOpenChange(false);
                navigate("/settings");
              }}
            >
              去更新
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
