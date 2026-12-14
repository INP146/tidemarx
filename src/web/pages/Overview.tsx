import { FiArchive, FiExternalLink, FiTrendingUp, FiUserCheck, FiUsers } from "react-icons/fi";
import { Link } from "wouter";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import { useApi } from "../api";
import { changeRows } from "../changes";
import { ChangeBars, ChangeLegend, TrendChart } from "../charts";
import { ChangeList, Deltas, Empty, ErrorBox, Header, KIND_LABEL, Loading, Metric, Section } from "../components";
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

/** 账号下各页共用的标题栏：概览页标题是账号名，其他页是页面名；下面一行是 @handle 和最近快照时间。 */
export function AccountHeader({ account, section, back }: { account: AccountSummary; section?: string; back?: string }) {
  return (
    <Header
      title={section ?? (account.displayName || account.username)}
      subtitle={
        <>
          @{account.username}
          {account.lastTakenAt && ` · 最近快照 ${formatTime(account.lastTakenAt)}`}
        </>
      }
      back={back}
      actions={
        <a className="x-outline-button" href={`https://x.com/${account.username}`} target="_blank" rel="noreferrer" title="在 X 上打开">
          <span>在 X 上打开</span>
          <FiExternalLink />
        </a>
      }
    />
  );
}

function Overview({ account, snapshots }: { account: AccountSummary; snapshots: SnapshotChanges[] }) {
  const latest = snapshots[0];
  const baseline = snapshots.at(-1);
  const period = latest && !latest.baseline ? `${formatMonthDay(latest.previousTakenAt!)} – ${formatMonthDay(latest.takenAt)}` : null;
  const recent = changeRows(snapshots).slice(0, RECENT);
  const periodSub = (kind: "follower" | "following") =>
    latest && period ? (
      <>
        <Deltas up={latest[kind].followed.length} down={latest[kind].unfollowed.length} /> 本期 {period}
      </>
    ) : (
      "基线"
    );

  return (
    <>
      <div className="x-metrics">
        <Metric icon={<FiUsers />} label="Follower" value={account.followers} sub={periodSub("follower")} />
        <Metric icon={<FiUserCheck />} label="Following" value={account.following} sub={periodSub("following")} />
        <Metric
          icon={<FiTrendingUp />}
          label="Follower 净变化"
          value={baseline ? formatSigned(account.followers - baseline.follower.total) : "—"}
          sub={baseline && `自基线 ${formatDate(baseline.takenAt)}`}
        />
        <Metric icon={<FiArchive />} label="快照" value={account.snapshots} sub={latest && `最近 ${formatDate(latest.takenAt)}`} />
      </div>

      {(["follower", "following"] as const).map((kind) => (
        <div key={kind} className="x-split">
          <Section title={`${KIND_LABEL[kind]} 人数`} body>
            <TrendChart snapshots={snapshots} kind={kind} />
          </Section>
          <Section title={`每期 ${KIND_LABEL[kind]} 增减`} aside={<ChangeLegend />} body>
            <ChangeBars snapshots={snapshots} kind={kind} />
          </Section>
        </div>
      ))}

      <Section
        title="最近变化"
        aside={
          <Link href={`/accounts/${account.id}/changes`} className="x-more-link">
            全部变化
          </Link>
        }
      >
        {recent.length > 0 ? <ChangeList rows={recent} accountId={account.id} /> : <Empty>只有基线，导入下一份归档后这里会列出变化。</Empty>}
      </Section>

      <Section title="快照历史">
        <SnapshotList snapshots={snapshots} />
      </Section>
    </>
  );
}

function SnapshotList({ snapshots }: { snapshots: SnapshotChanges[] }) {
  return (
    <div className="x-list">
      <div className="x-list-head x-cols-snapshots">
        <span>快照时间</span>
        <span className="right">Follower</span>
        <span className="right">变化</span>
        <span className="right">Following</span>
        <span className="right">变化</span>
      </div>
      {snapshots.map((s) => (
        <div key={s.snapshotId} className="x-list-row x-cols-snapshots">
          <span className="num">{formatTime(s.takenAt)}</span>
          <span className="num right">{formatCount(s.follower.total)}</span>
          <span className="right">{s.baseline ? <span className="muted">基线</span> : <Deltas up={s.follower.followed.length} down={s.follower.unfollowed.length} />}</span>
          <span className="num right">{formatCount(s.following.total)}</span>
          <span className="right">{s.baseline ? <span className="muted">基线</span> : <Deltas up={s.following.followed.length} down={s.following.unfollowed.length} />}</span>
        </div>
      ))}
    </div>
  );
}
