import { useState } from "react";
import { Link } from "wouter";
import type { AccountSummary } from "../../shared/api";
import type { AutoCollect, CollectorOverview, TrackingBody } from "../../shared/collector";
import { errorMessage, sendJson, useApi, useDataChanged, useStartTracking } from "../api";
import { Empty, ErrorBox, Header, Section, UserCell } from "../components";
import { formatCount, formatTime } from "../format";

/** 被追踪账号的列表：每个账号采集得怎么样、存了多少，点进去是详情页。采集的开关和间隔在设置页。停止追踪的单独一组。 */
export function AccountsPage({ accounts }: { accounts: AccountSummary[] }) {
  const overview = useApi<CollectorOverview>("/collector");
  const startTracking = useStartTracking();
  const tracked = accounts.filter((a) => a.stoppedAt === null);
  const stopped = accounts.filter((a) => a.stoppedAt !== null);
  return (
    <>
      <Header
        title="账号"
        subtitle={`追踪了 ${formatCount(tracked.length)} 个`}
        actions={
          <button type="button" className="x-outline-button" onClick={startTracking}>
            追踪账号
          </button>
        }
      />
      {overview.status === "error" && <ErrorBox message={`看不到采集状态：${overview.message}`} />}
      {tracked.length === 0 ? (
        <Empty>现在没有在追踪的账号。</Empty>
      ) : (
        <div className="x-user-list">
          {tracked.map((a) => (
            <UserCell
              key={a.id}
              userId={a.id}
              known={a}
              compact
              meta={
                <>
                  <Counts account={a} />
                  {overview.status === "ok" && <CollectStatus auto={overview.data.autoCollect.find((x) => x.accountId === a.id)} />}
                </>
              }
            />
          ))}
        </div>
      )}
      {stopped.length > 0 && (
        <Section title="已停止追踪">
          <div className="x-user-list">
            {stopped.map((a) => (
              <StoppedAccount key={a.id} account={a} />
            ))}
          </div>
        </Section>
      )}
    </>
  );
}

function Counts({ account: a }: { account: AccountSummary }) {
  return (
    <div className="num">
      {a.snapshots === 0
        ? "还没有快照"
        : `${formatCount(a.followers)} 关注者 · ${formatCount(a.following)} 正在关注 · ${formatCount(a.snapshots)} 次快照，最近 ${formatTime(a.lastTakenAt!)}`}
    </div>
  );
}

/** 停止追踪的账号：数据照样能看，可以恢复。恢复后自动采集仍是关的，去设置页打开。 */
function StoppedAccount({ account }: { account: AccountSummary }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dataChanged = useDataChanged();
  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendJson("PUT", `/collector/accounts/${account.id}/tracking`, { tracking: true } satisfies TrackingBody);
      dataChanged();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <UserCell
      userId={account.id}
      known={account}
      compact
      meta={
        <>
          <Counts account={account} />
          <div className="num">{formatTime(account.stoppedAt!)} 停止</div>
          {error && <p className="x-form-error">{error}</p>}
        </>
      }
      aside={
        <button type="button" className="x-outline-button" disabled={busy} onClick={() => void resume()}>
          恢复追踪
        </button>
      }
    />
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
