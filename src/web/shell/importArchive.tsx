import { useEffect } from "react";
import { readSnapshot } from "../../archive";
import { openZipArchive } from "../../archive/zip";
import type { ImportResult, KindCheck, SnapshotCheck } from "../../shared/api";
import type { Snapshot } from "../../shared/snapshot";
import { Deltas } from "../components";
import { formatCount, formatTime } from "../format";

export type ImportState =
  | { status: "idle" }
  | { status: "working"; step: string }
  | { status: "done"; snapshot: Snapshot; result: ImportResult }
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
  // 成功的提示几秒后自动收起；出错的、核对出不一致的留着，直到用户关掉。
  useEffect(() => {
    if (state.status !== "done" || (state.result.outcome === "checked" && !state.result.check.consistent)) return;
    const timer = setTimeout(onClose, 8000);
    return () => clearTimeout(timer);
  }, [state, onClose]);

  if (state.status === "idle") return null;
  return (
    <div className={state.status === "error" ? "x-toast x-toast-error" : "x-toast"} role="status">
      {state.status === "working" && <span>{state.step}</span>}
      {state.status === "error" && <span>{state.message}</span>}
      {state.status === "done" && state.result.outcome === "imported" && (
        <div className="x-toast-body">
          <strong>已导入 @{state.snapshot.account.username}</strong>
          {state.result.changes.baseline ? (
            <span className="muted">
              基线 · 关注者 {formatCount(state.result.changes.follower.total)} · 正在关注 {formatCount(state.result.changes.following.total)}
            </span>
          ) : (
            <span className="muted">
              关注者 <Deltas up={state.result.changes.follower.followed.length} down={state.result.changes.follower.unfollowed.length} /> · 正在关注{" "}
              <Deltas up={state.result.changes.following.followed.length} down={state.result.changes.following.unfollowed.length} />
            </span>
          )}
        </div>
      )}
      {state.status === "done" && state.result.outcome === "checked" && <CheckBody username={state.snapshot.account.username} check={state.result.check} />}
      {state.status !== "working" && (
        <button type="button" onClick={onClose}>
          关闭
        </button>
      )}
    </div>
  );
}

/** 比最新快照更早的归档：只核对，不写入。 */
function CheckBody({ username, check }: { username: string; check: SnapshotCheck }) {
  const problems = (["follower", "following"] as const).flatMap((kind) => describe(kind === "follower" ? "关注者" : "正在关注", check[kind]));
  return (
    <div className="x-toast-body">
      <strong>
        @{username} 的归档（{formatTime(check.takenAt)}）比最新快照早，只核对，没有写入
      </strong>
      <span className="muted">
        {check.consistent
          ? `和 ${formatTime(check.previousTakenAt)} – ${formatTime(check.nextTakenAt)} 的记录一致`
          : `和 ${formatTime(check.previousTakenAt)} – ${formatTime(check.nextTakenAt)} 的记录不一致：${problems.join("；")}`}
      </span>
    </div>
  );
}

function describe(label: string, c: KindCheck): string[] {
  const parts = [
    c.missing.length > 0 && `少了 ${formatCount(c.missing.length)} 个一直在的人`,
    c.extra.length > 0 && `多了 ${formatCount(c.extra.length)} 个记录里没有的人`,
    !c.orderMatches && "顺序和记录不同",
  ].filter((p): p is string => typeof p === "string");
  return parts.length > 0 ? [`${label}${parts.join("、")}`] : [];
}
