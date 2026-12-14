import { Link } from "wouter";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import { useApi } from "../api";
import { changeRows } from "../changes";
import { ChangeBars, TrendChart } from "../charts";
import { ChangeTable, Deltas, Empty, ErrorBox, Loading, PageHeader, Panel, StatTile } from "../components";
import { formatCount, formatDate, formatMonthDay, formatSigned, formatTime } from "../format";

const RECENT = 10;

export function OverviewPage({ account }: { account: AccountSummary }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  return (
    <>
      <AccountHeader account={account} />
      {snapshots.status === "loading" && <Loading />}
      {snapshots.status === "error" && <ErrorBox message={snapshots.message} />}
      {snapshots.status === "ok" && <Overview account={account} snapshots={snapshots.data} />}
    </>
  );
}

export function AccountHeader({ account, section }: { account: AccountSummary; section?: string }) {
  return (
    <PageHeader
      title={section ? `${section}` : account.displayName || account.username}
      subtitle={
        <>
          <a href={`https://x.com/${account.username}`} target="_blank" rel="noreferrer" className="link">
            @{account.username} ↗
          </a>
          <span className="dot-sep">·</span>
          <span className="mono">{account.id}</span>
        </>
      }
      aside={account.lastTakenAt && <span className="muted">最近快照 {formatTime(account.lastTakenAt)}</span>}
    />
  );
}

function Overview({ account, snapshots }: { account: AccountSummary; snapshots: SnapshotChanges[] }) {
  const latest = snapshots[0];
  const baseline = snapshots.at(-1);
  const period = latest && !latest.baseline ? `${formatMonthDay(latest.previousTakenAt!)} – ${formatMonthDay(latest.takenAt)}` : null;
  const recent = changeRows(snapshots).slice(0, RECENT);

  return (
    <div className="stack">
      <div className="stat-row">
        <StatTile label="Follower" value={account.followers}>
          {latest && period ? (
            <>
              <Deltas up={latest.follower.followed.length} down={latest.follower.unfollowed.length} /> 本期 {period}
            </>
          ) : (
            "基线"
          )}
        </StatTile>
        <StatTile label="Following" value={account.following}>
          {latest && period ? (
            <>
              <Deltas up={latest.following.followed.length} down={latest.following.unfollowed.length} /> 本期 {period}
            </>
          ) : (
            "基线"
          )}
        </StatTile>
        <StatTile label="Follower 净变化" value={baseline ? formatSigned(account.followers - baseline.follower.total) : "—"}>
          {baseline && `自基线 ${formatDate(baseline.takenAt)}`}
        </StatTile>
        <StatTile label="快照" value={account.snapshots}>
          {latest && `最近 ${formatDate(latest.takenAt)}`}
        </StatTile>
      </div>

      <div className="chart-row">
        <Panel title="Follower 人数">
          <TrendChart snapshots={snapshots} kind="follower" />
        </Panel>
        <Panel title="每期 Follower 增减">
          <ChangeBars snapshots={snapshots} kind="follower" />
        </Panel>
      </div>
      <div className="chart-row">
        <Panel title="Following 人数">
          <TrendChart snapshots={snapshots} kind="following" />
        </Panel>
        <Panel title="每期 Following 增减">
          <ChangeBars snapshots={snapshots} kind="following" />
        </Panel>
      </div>

      <div className="table-row">
        <Panel
          flush
          title="最近变化"
          aside={
            <Link href={`/accounts/${account.id}/changes`} className="link">
              全部变化 →
            </Link>
          }
        >
          {recent.length > 0 ? <ChangeTable rows={recent} accountId={account.id} /> : <Empty>只有基线，导入下一份归档后这里会列出变化。</Empty>}
        </Panel>
        <Panel flush title="快照历史">
          <SnapshotTable snapshots={snapshots} />
        </Panel>
      </div>
    </div>
  );
}

function SnapshotTable({ snapshots }: { snapshots: SnapshotChanges[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>快照时间</th>
            <th className="right">Follower</th>
            <th className="right">变化</th>
            <th className="right">Following</th>
            <th className="right">变化</th>
          </tr>
        </thead>
        <tbody>
          {snapshots.map((s) => (
            <tr key={s.snapshotId}>
              <td className="nowrap">{formatTime(s.takenAt)}</td>
              <td className="right num">{formatCount(s.follower.total)}</td>
              <td className="right num">{s.baseline ? <span className="muted">基线</span> : <Deltas up={s.follower.followed.length} down={s.follower.unfollowed.length} />}</td>
              <td className="right num">{formatCount(s.following.total)}</td>
              <td className="right num">{s.baseline ? <span className="muted">基线</span> : <Deltas up={s.following.followed.length} down={s.following.unfollowed.length} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
