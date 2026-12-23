import { AlertDialog } from "@base-ui/react/alert-dialog";
import { type ReactNode, useState } from "react";
import { FiCheck } from "react-icons/fi";
import type { PostCollect, PostCollectBody, PostGroup, PostSyncBody } from "../../shared/collector";
import { sendJson } from "../api";
import { formatCount, formatTime } from "../format";
import { ChoiceSelect } from "../pages/settings/parts";
import { groupText, KindRow, sourceBlocker, type Sources, useAction } from "./schedule";

const WHAT = [
  { key: "originals", label: "原创和引用" },
  { key: "replies", label: "回复" },
  { key: "reposts", label: "转发" },
] as const;

/** 下拉里“不同步”的值；分组的 ID 从 1 开始。 */
const NO_GROUP = 0;

/** 帖子的同步：放在哪个同步分组（不在分组里就是不同步）、存哪几类、现在就同步、全量扫描。没有试跑，第一次加入分组就开始，所以存哪几类不同步时也能先选好。 */
export function PostSync({ posts, groups, sources, reload }: { posts: PostCollect; groups: PostGroup[]; sources: Sources; reload: () => void }) {
  const { busy, error, run } = useAction(reload);
  const [scanning, setScanning] = useState(false);
  const url = `/collector/accounts/${posts.accountId}/posts`;
  const { groupId, via, originals, replies, reposts, media } = posts;
  const enabled = groupId !== null;
  const blocked = !enabled && sourceBlocker(via, sources) !== null;
  const groupItems = [
    { value: NO_GROUP, label: "不同步" },
    ...groups.map((g) => ({ value: g.id, label: groupText(g), disabled: blocked })),
  ];
  const save = (part: Partial<PostCollectBody>) =>
    run(() => sendJson("PUT", url, { groupId, via, originals, replies, reposts, media, ...part } satisfies PostCollectBody));
  const sync = (full: boolean) => run(() => sendJson("POST", `${url}/sync`, { full } satisfies PostSyncBody));
  // 至少留一种，关着时也一样（不然打不开）；图片和视频不算，它们跟着帖子。
  const only = WHAT.filter((w) => posts[w.key]).length === 1;

  return (
    <KindRow
      label="帖子"
      status={statusText(posts, sources)}
      enabled={enabled}
      via={via}
      sources={sources}
      busy={busy}
      onVia={(v) => save({ via: v })}
      options={<ChoiceSelect label="放在哪个同步分组" items={groupItems} value={groupId ?? NO_GROUP} disabled={busy} onChange={(v) => save({ groupId: v === NO_GROUP ? null : v })} />}
    >
      <div className="x-kind-actions">
        <div className="x-filter-group" role="group" aria-label="存哪些">
          {WHAT.map((w) => (
            <Toggle key={w.key} on={posts[w.key]} disabled={busy || (posts[w.key] && only)} onClick={() => save({ [w.key]: !posts[w.key] })}>
              {w.label}
            </Toggle>
          ))}
          <Toggle on={media} disabled={busy} onClick={() => save({ media: !media })}>
            下载图片和视频
          </Toggle>
        </div>
        {enabled && (
          <>
            <button type="button" className="x-outline-button" disabled={busy || posts.running !== null} onClick={() => sync(false)}>
              现在同步
            </button>
            <button type="button" className="x-outline-button" disabled={busy || posts.running !== null} onClick={() => setScanning(true)}>
              全量扫描…
            </button>
          </>
        )}
      </div>
      {error && <p className="x-form-error">{error}</p>}
      <AlertDialog.Root open={scanning} onOpenChange={(o) => setScanning(o)}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="x-dialog-backdrop" />
          <AlertDialog.Popup className="x-dialog x-dialog-small">
            <AlertDialog.Title className="x-dialog-title">扫描 @{sources.account.username} 的全部帖子？</AlertDialog.Title>
            <AlertDialog.Description className="muted">
              从最新的一直往前翻，翻到 X 不再给为止，网页上大约只能翻到最近 3200 条。每 20 条一次请求，最多会让
              {posts.via === "alt" ? "小号" : "它自己的号"}
              发出一百多次。别的采集会插在中间先做。已经存下的不会重复，中途关掉同步就停下。
            </AlertDialog.Description>
            <div className="x-dialog-actions">
              <AlertDialog.Close className="x-outline-button">取消</AlertDialog.Close>
              <button
                type="button"
                className="x-solid-button"
                onClick={() => {
                  setScanning(false);
                  sync(true);
                }}
              >
                开始扫描
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </KindRow>
  );
}

function Toggle({ on, disabled, onClick, children }: { on: boolean; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} className={on ? "x-pill is-active" : "x-pill"} disabled={disabled} onClick={onClick}>
      {on && <FiCheck aria-hidden />} {children}
    </button>
  );
}

function statusText(posts: PostCollect, sources: Sources): ReactNode {
  const { running, lastRun } = posts;
  if (posts.groupId === null) {
    return sourceBlocker(posts.via, sources) ?? (sources.account.posts.stored > 0 ? `没有同步，已经存下的 ${formatCount(sources.account.posts.stored)} 条都留着` : "没有同步。放进一个分组后先拉最近约 100 条，更早的用全量扫描");
  }
  if (running) {
    return (
      <>
        {running.full ? "正在全量扫描" : "正在同步"}：翻了 {formatCount(running.pages)} 页，新存下 {formatCount(running.itemsNew)} 条
        {running.waitingUntil && `。小号被限流或出错了，${formatTime(running.waitingUntil)} 再继续`}
      </>
    );
  }
  return (
    <>
      {!lastRun && "等着第一次同步"}
      {lastRun && (
        <>
          上次 {formatTime(lastRun.at)}{" "}
          {lastRun.status === "failed" ? (
            <span className="x-text-danger">失败{lastRun.message && `：${lastRun.message}`}</span>
          ) : lastRun.status === "skipped" ? (
            `跳过${lastRun.message ? `：${lastRun.message}` : ""}`
          ) : (
            `新存下 ${formatCount(lastRun.itemsNew)} 条`
          )}
        </>
      )}
      {posts.pendingGaps > 0 && ` · 还有 ${formatCount(posts.pendingGaps)} 条在等着补内容`}
    </>
  );
}
