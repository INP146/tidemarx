import { useEffect } from "react";
import { readSnapshot } from "../../archive";
import { openZipArchive } from "../../archive/zip";
import type { SnapshotChanges } from "../../shared/api";
import type { Snapshot } from "../../shared/snapshot";
import { Deltas } from "../components";
import { formatCount } from "../format";

export type ImportState =
  | { status: "idle" }
  | { status: "working"; step: string }
  | { status: "done"; snapshot: Snapshot; changes: SnapshotChanges }
  | { status: "error"; message: string };

export async function readZip(file: File): Promise<Snapshot> {
  const zip = await openZipArchive(file);
  try {
    return await readSnapshot(zip);
  } finally {
    await zip.close();
  }
}

export function ImportToast({ state, onClose }: { state: ImportState; onClose: () => void }) {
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
