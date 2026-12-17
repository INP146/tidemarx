import { type ReactNode, useState } from "react";
import { Link } from "wouter";
import type { AccountSummary, SnapshotChanges } from "../shared/api";
import type { RelationKind } from "../shared/snapshot";
import { type Loaded, useApi } from "./api";
import { recentChanges } from "./changes";
import { ChangeList, Deltas, ErrorBox, KIND_LABEL } from "./components";
import { formatCount, formatTime } from "./format";
import { foldQuiet } from "./segments";

/** 快照历史卡片先列几次，其余点“显示全部”在卡片里展开（没有单独的快照页）。 */
const SNAPSHOTS_SHOWN = 5;

/**
 * 右栏，照 X 网页版首页的右栏（“推荐关注”那种圆角卡片）：最近变化、快照历史。只在账号相关的页面出现；
 * 1024px 以下收起，概览页改在正文里放这两块（.x-narrow-only）。
 */
export function RightRail({ account, onChangesPage }: { account: AccountSummary; onChangesPage: boolean }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  return (
    <aside className="x-right-rail" aria-label="侧栏">
      {/* 变化页本身就是完整的列表，不再放一份最近变化。 */}
      {!onChangesPage && <RecentChangesCard account={account} snapshots={snapshots} />}
      <SnapshotsCard key={account.id} snapshots={snapshots} />
    </aside>
  );
}

function Card({ id, title, snapshots, children }: { id: string; title: string; snapshots: Loaded<SnapshotChanges[]>; children: ReactNode }) {
  return (
    <section className="x-card" aria-labelledby={id}>
      <h2 id={id} className="x-card-title">
        {title}
      </h2>
      {snapshots.status === "error" && <ErrorBox message={snapshots.message} />}
      {snapshots.status === "ok" && children}
    </section>
  );
}

function RecentChangesCard({ account, snapshots }: { account: AccountSummary; snapshots: Loaded<SnapshotChanges[]> }) {
  const rows = snapshots.status === "ok" ? recentChanges(snapshots.data) : [];
  return (
    <Card id="aside-recent" title="最近变化" snapshots={snapshots}>
      {rows.length > 0 ? (
        <>
          <ChangeList rows={rows} accountId={account.id} compact />
          <Link href={`/accounts/${account.id}/changes`} className="x-card-more">
            显示全部
          </Link>
        </>
      ) : (
        <p className="x-card-empty">目前没有关注或取关记录。</p>
      )}
    </Card>
  );
}

function SnapshotsCard({ snapshots }: { snapshots: Loaded<SnapshotChanges[]> }) {
  return (
    <Card id="aside-snapshots" title="快照历史" snapshots={snapshots}>
      {snapshots.status === "ok" && <SnapshotTimeline snapshots={snapshots.data} />}
    </Card>
  );
}

/**
 * 快照历史的时间轴：右栏的卡片和概览页（右栏收起时）共用。先列几行，其余点“显示全部”展开（没有单独的快照页）。
 * 左边一条竖线串起每次快照的圆点，最新一次实心高亮，基线空心。还有没列出的快照时竖线不收尾，表示往下还有。
 * 连续两次以上没有变化的快照折成一行（foldQuiet），频繁采集时才看得到有变化的那几次。
 */
export function SnapshotTimeline({ snapshots }: { snapshots: readonly SnapshotChanges[] }) {
  const [all, setAll] = useState(false);
  const items = foldQuiet(snapshots);
  const shown = all ? items : items.slice(0, SNAPSHOTS_SHOWN);
  return (
    <>
      {shown.length > 0 && (
        <ol className={`x-timeline${shown.length < items.length ? " is-truncated" : ""}`}>
          {shown.map((item, i) => {
            if (item.type === "quiet") {
              const s = item.snapshots[0]!;
              return (
                <li key={`quiet-${s.snapshotId}`} className="x-timeline-item is-quiet">
                  <strong className="num">
                    {formatTime(item.from)} – {formatTime(item.to)}
                  </strong>
                  <div className="x-card-snapshot-counts">
                    <span className="muted">{formatCount(item.count)} 次快照，没有变化</span>
                    {(["follower", "following"] as RelationKind[]).map((kind) => (
                      <span key={kind}>
                        <span className="muted">{KIND_LABEL[kind]}</span> <span className="num">{formatCount(s[kind].total)}</span>
                      </span>
                    ))}
                  </div>
                </li>
              );
            }
            const s = item.snapshot;
            return (
              <li key={s.snapshotId} className={`x-timeline-item${i === 0 ? " is-latest" : ""}${s.baseline ? " is-baseline" : ""}`}>
                <strong className="num">{formatTime(s.takenAt)}</strong>
                <div className="x-card-snapshot-counts">
                  {(["follower", "following"] as RelationKind[]).map((kind) => (
                    <span key={kind}>
                      <span className="muted">{KIND_LABEL[kind]}</span> <span className="num">{formatCount(s[kind].total)}</span>{" "}
                      {s.baseline ? <span className="muted">基线</span> : <Deltas up={s[kind].followed.length} down={s[kind].unfollowed.length} />}
                    </span>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {items.length > SNAPSHOTS_SHOWN && (
        <button type="button" className="x-card-more" onClick={() => setAll((v) => !v)}>
          {all ? "收起" : `显示全部 ${formatCount(snapshots.length)} 次`}
        </button>
      )}
    </>
  );
}
