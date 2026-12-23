import { useState } from "react";
import { FiMoreHorizontal } from "react-icons/fi";
import type { AccountSummary } from "../../shared/api";
import type { AutoCollect, PostCollect, PostGroup, TrackingBody } from "../../shared/collector";
import { errorMessage, sendJson, useDataChanged, useStartTracking } from "../api";
import { CollectPanel, useCollector } from "../collect/collectPanel";
import { groupText } from "../collect/schedule";
import { Empty, ErrorBox, Header, Section, UserCell } from "../components";
import { formatCount, formatTime } from "../format";

/** 被追踪账号的列表：每个账号采集得怎么样、存了多少，点进去是详情页。采集的开关和间隔在每行“···”的面板里。停止追踪的单独一组。 */
export function AccountsPage({ accounts }: { accounts: AccountSummary[] }) {
  const overview = useCollector();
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
            <TrackedAccount
              key={a.id}
              account={a}
              status={
                overview.status === "ok"
                  ? {
                      auto: overview.data.autoCollect.find((x) => x.accountId === a.id),
                      posts: overview.data.posts.find((x) => x.accountId === a.id),
                      groups: overview.data.postGroups,
                    }
                  : null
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

interface Status {
  auto: AutoCollect | undefined;
  posts: PostCollect | undefined;
  groups: PostGroup[];
}

/** 在追踪的账号：悬停或点“···”，或者点采集状态，就地打开采集设置的面板。 */
function TrackedAccount({ account, status }: { account: AccountSummary; status: Status | null }) {
  const [open, setOpen] = useState(false);
  return (
    <UserCell
      userId={account.id}
      known={account}
      compact
      meta={
        <>
          <Counts account={account} />
          {status && <CollectStatus {...status} onOpen={() => setOpen(true)} />}
        </>
      }
      menu={
        <CollectPanel
          account={account}
          open={open}
          onOpenChange={setOpen}
          openOnHover
          trigger={
            <button type="button" className="x-icon-button x-cell-menu" aria-label={`@${account.username} 的采集设置`}>
              <FiMoreHorizontal />
            </button>
          }
        />
      }
    />
  );
}

function Counts({ account: a }: { account: AccountSummary }) {
  return (
    <div className="num">
      {a.snapshots === 0
        ? a.posts.stored === 0 && "还没有数据"
        : `${formatCount(a.followers)} 关注者 · ${formatCount(a.following)} 关注 · ${formatCount(a.snapshots)} 次快照，最近 ${formatTime(a.lastTakenAt!)}`}
      {a.posts.stored > 0 && `${a.snapshots > 0 ? " · " : ""}${formatCount(a.posts.stored)} 条帖子`}
    </div>
  );
}

/** 停止追踪的账号：数据照样能看，可以恢复。恢复后自动采集仍是关的，在“···”里打开。 */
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

/** 每一类开着的采集一行状态，点了打开面板改；都没开时说一声。 */
function CollectStatus({ auto, posts, groups, onOpen }: Status & { onOpen: () => void }) {
  const rows = [auto && auto.phase.kind !== "off" && { text: followText(auto), last: auto.lastRun }, posts && posts.groupId !== null && { text: postText(posts, groups.find((g) => g.id === posts.groupId)), last: posts.lastRun }].filter((r) => !!r);
  if (rows.length === 0) rows.push({ text: "没开自动采集", last: null });
  return rows.map(({ text, last }) => (
    <div key={text}>
      <button type="button" className="x-link-button x-collect-status num" onClick={onOpen}>
        {text}
      </button>
      {last?.status === "failed" && (
        <span className="x-text-danger">
          {" "}
          · 上次（{formatTime(last.at)}）失败{last.message && `：${last.message}`}
        </span>
      )}
      {last?.status === "skipped" && ` · 上次跳过${last.message ? `：${last.message}` : ""}`}
    </div>
  ));
}

function followText({ phase, intervalHours }: AutoCollect): string {
  if (phase.kind === "trial") return phase.trial.status === "running" ? "关注：正在试跑" : phase.trial.status === "ready" ? "关注：试跑完了，等你确认" : "关注：试跑失败";
  return phase.kind === "on" ? `关注：每 ${intervalHours} 小时采集，下次 ${formatTime(phase.nextRunAt)}` : "";
}

/** 不写下次几点：轮到它的时间随组里的账号变。 */
function postText({ running, lastRun }: PostCollect, group: PostGroup | undefined): string {
  if (running) return `帖子：${running.full ? "正在全量扫描" : "正在同步"}`;
  // 失败和跳过的由 CollectStatus 写明时间和原因。
  const last = !lastRun ? "，等着第一次同步" : lastRun.status === "ok" || lastRun.status === "partial" ? `，上次 ${formatTime(lastRun.at)}` : "";
  return `帖子：${group ? groupText(group) : ""}${last}`;
}
