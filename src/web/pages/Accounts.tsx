import { Link } from "wouter";
import type { AccountSummary } from "../../shared/api";
import type { AutoCollect, CollectorOverview } from "../../shared/collector";
import { useApi, useStartTracking } from "../api";
import { ErrorBox, Header, UserCell } from "../components";
import { formatCount, formatTime } from "../format";

/** 被追踪账号的列表：每个账号采集得怎么样、存了多少，点进去是详情页。采集的开关和间隔在设置页。 */
export function AccountsPage({ accounts }: { accounts: AccountSummary[] }) {
  const overview = useApi<CollectorOverview>("/collector");
  const startTracking = useStartTracking();
  return (
    <>
      <Header
        title="账号"
        subtitle={`追踪了 ${formatCount(accounts.length)} 个`}
        actions={
          <button type="button" className="x-outline-button" onClick={startTracking}>
            追踪账号
          </button>
        }
      />
      {overview.status === "error" && <ErrorBox message={`看不到采集状态：${overview.message}`} />}
      <div className="x-user-list">
        {accounts.map((a) => (
          <UserCell
            key={a.id}
            userId={a.id}
            known={a}
            compact
            meta={
              <>
                <div className="num">
                  {a.snapshots === 0
                    ? "还没有快照"
                    : `${formatCount(a.followers)} 关注者 · ${formatCount(a.following)} 正在关注 · ${formatCount(a.snapshots)} 次快照，最近 ${formatTime(a.lastTakenAt!)}`}
                </div>
                {overview.status === "ok" && <CollectStatus auto={overview.data.autoCollect.find((x) => x.accountId === a.id)} />}
              </>
            }
          />
        ))}
      </div>
    </>
  );
}

/** 一行采集状态，点进设置页改。 */
function CollectStatus({ auto }: { auto: AutoCollect | undefined }) {
  if (!auto) return null;
  const { phase, lastRun } = auto;
  const failed = phase.kind === "on" && lastRun?.status === "failed";
  const text =
    phase.kind === "off"
      ? "没开自动采集"
      : phase.kind === "on"
        ? `关注：每 ${auto.intervalHours} 小时采集，下次 ${formatTime(phase.nextRunAt)}`
        : phase.trial.status === "running"
          ? "关注：正在试跑"
          : phase.trial.status === "ready"
            ? "关注：试跑完了，等你确认"
            : "关注：试跑失败";
  return (
    <div>
      <Link href="/settings" className="x-link num">
        {text}
      </Link>
      {failed && (
        <span className="x-text-danger">
          {" "}
          · 上次（{formatTime(lastRun.at)}）失败{lastRun.message && `：${lastRun.message}`}
        </span>
      )}
      {phase.kind === "on" && lastRun?.status === "skipped" && ` · 上次跳过${lastRun.message ? `：${lastRun.message}` : ""}`}
    </div>
  );
}
