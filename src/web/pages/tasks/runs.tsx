import type { ReactNode } from "react";
import { FiAlertTriangle, FiCheck, FiClock, FiLoader, FiSkipForward, FiX } from "react-icons/fi";
import { Link } from "wouter";
import type { CollectProgress, CollectRun, DataKind, PostSyncBody, TrialKind } from "../../../shared/collector";
import { sendJson } from "../../api";
import { useAction } from "../../collect/schedule";
import { collectUrl, Deltas, KIND_LABEL, personUrl } from "../../components";
import { formatClock, formatCount, formatDuration, formatExact, formatTime } from "../../format";
import { AccountAvatar, AccountName } from "../../profiles";

// 一次采集一行：头像（角上是状态）、谁和哪一类、一句话说到哪了或者结果怎样。

type FollowTask = Extract<CollectRun, { kind: "follows" }>;
type PostTask = Extract<CollectRun, { kind: "posts" }>;

/** 这么久没有新进展，提示多半在等 X 的限流（twscrape 遇到限流会等窗口结束）。 */
const STALL_MS = 2 * 60_000;

/** 定时的是平常的，不写。 */
const PURPOSE_LABEL: Record<CollectRun["purpose"], string | null> = { trial: "试跑", scheduled: null, manual: "手动同步", full: "全量扫描" };
export const KIND_NAME: Record<DataKind, string> = { follows: "关注", posts: "帖子" };

function RunRow(props: { run: CollectRun; icon: ReactNode; aside: ReactNode; children: ReactNode }) {
  const { run } = props;
  const about = [KIND_NAME[run.kind], PURPOSE_LABEL[run.purpose], run.via === "self" && "用自己的号"].filter(Boolean).join(" · ");
  return (
    <article className="x-run">
      <span className="x-run-avatar">
        <AccountAvatar userId={run.accountId} name={run.username} />
        <span className="x-run-icon">{props.icon}</span>
      </span>
      <div className="x-run-copy">
        <div className="x-run-title">
          <Link href={personUrl(run.accountId)}>
            <AccountName userId={run.accountId} name={`@${run.username}`} />
          </Link>
          <span>{about}</span>
        </div>
        {props.children}
      </div>
      <div className="x-run-aside num">{props.aside}</div>
    </article>
  );
}

/** 只有条，数字由旁边的文字写。total 不知道时是空的；数会滞后或者是估算的，所以最多画满。 */
export function ProgressTrack({ label, done, total }: { label: string; done: number; total: number | null }) {
  const ratio = share(done, total);
  return (
    <span className="x-progress" role="progressbar" aria-label={label} aria-valuenow={total ? Math.round(ratio * 100) : undefined} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${ratio * 100}%` }} />
    </span>
  );
}

const share = (done: number, total: number | null) => (total ? Math.min(1, done / total) : 0);
/** 没做完的不写成 100%。 */
export const percentText = (done: number, total: number | null) => (total ? `${Math.min(99, Math.floor(share(done, total) * 100))}%` : null);

/** 正在进行的一次。知道大概一共多少的才有百分比和进度条：关注按资料里的人数，帖子第一次同步按页数，全量扫描按资料里的帖子数估。 */
export function RunningRun({ run }: { run: CollectRun }) {
  if (run.state.status !== "running") return null;
  const { text, note, waiting, done, total } = run.kind === "posts" ? postProgress(run) : followProgress(run);
  return (
    <RunRow run={run} icon={waiting ? <FiClock aria-label="等待中" /> : <FiLoader className="x-spin x-text-accent" aria-label="进行中" />} aside={percentText(done, total) ?? ""}>
      <p title={`${formatTime(run.startedAt)} 开始`}>
        {text}
        {note && <span className="x-run-note"> · {note}</span>}
      </p>
      {total !== null && <ProgressTrack label={`@${run.username} 的${KIND_NAME[run.kind]}`} done={done} total={total} />}
    </RunRow>
  );
}

interface Progress {
  text: string;
  note?: string;
  waiting: boolean;
  done: number;
  total: number | null;
}

function postProgress(run: PostTask): Progress {
  if (run.state.status !== "running") throw new Error("只给进行中的用");
  const { queued, waitingUntil, failures } = run.state;
  const seen = run.pages === 0 ? null : `看了 ${formatCount(run.itemsSeen)} 条，新存 ${formatCount(run.itemsNew)} 条`;
  const [done, total] = run.pageLimit !== null ? [run.pages, run.pageLimit] : [run.itemsSeen, run.itemsExpected];
  const hold = waitingUntil ? `${failures > 0 ? `出错 ${failures} 次` : "被 X 限流"}，${formatClock(waitingUntil)} 继续` : queued ? "排队中" : undefined;
  return { text: seen ?? hold ?? "刚开始", note: seen ? hold : undefined, waiting: hold !== undefined, done, total };
}

function followProgress(run: FollowTask): Progress {
  if (run.state.status !== "running") throw new Error("只给进行中的用");
  const { queued, progress: p } = run.state;
  if (queued || !p) return { text: queued ? "排队中" : "刚开始", waiting: queued, done: 0, total: null };
  const idle = Date.now() - Date.parse(p.updatedAt);
  return {
    text: phaseText(p),
    note: idle > STALL_MS ? `${formatDuration(idle)}没有进展，多半在等 X 的限流，最多等 20 分钟` : undefined,
    waiting: idle > STALL_MS,
    done: p.followers + p.following,
    total: p.reported && p.reported.followers + p.reported.following,
  };
}

function phaseText({ phase, reported, followers, following }: CollectProgress): string {
  if (phase === "profile") return "正在读取资料";
  const [label, done, total] = phase === "followers" ? [KIND_LABEL.follower, followers, reported?.followers] : [KIND_LABEL.following, following, reported?.following];
  return `${label} ${formatCount(done)}${total === undefined ? "" : ` / ${formatCount(total)}`}`;
}

// ---- 结束了的 ----

const DONE_ICON = {
  ok: <FiCheck className="x-text-ok" aria-label="成功" />,
  partial: <FiCheck className="x-text-ok" aria-label="部分完成" />,
  skipped: <FiSkipForward className="muted" aria-label="跳过" />,
  failed: <FiX className="x-text-danger" aria-label="失败" />,
} as const;

export function FinishedRun({ run, reload }: { run: CollectRun; reload: () => void }) {
  if (run.state.status === "running") return null;
  const { state } = run;
  return (
    <RunRow
      run={run}
      icon={DONE_ICON[state.status]}
      aside={
        <span title={`${formatTime(run.startedAt)} 开始，用时 ${formatDuration(Date.parse(state.finishedAt) - Date.parse(run.startedAt))}`}>{formatClock(run.startedAt)}</span>
      }
    >
      {run.kind === "posts" ? <PostOutcome run={run} /> : <FollowOutcome run={run} />}
      {/* 之后又跑过的不用再试。 */}
      {state.status === "failed" && run.latest && <Retry run={run} reload={reload} />}
    </RunRow>
  );
}

function PostOutcome({ run }: { run: PostTask }) {
  if (run.state.status === "running") return null;
  const { status, message } = run.state;
  const stored = run.itemsNew > 0 ? `新存 ${formatCount(run.itemsNew)} 条` : null;
  if (status === "ok") return <p>{stored ?? "没有新的"}</p>;
  if (status === "partial")
    return (
      <p>
        {stored ?? "没有新的"}
        {message && <span className="x-run-note"> · {message}</span>}
      </p>
    );
  return (
    <p className={status === "failed" ? "x-text-danger" : undefined}>
      {message ?? "没有做完"}
      {stored && <span className="x-run-note"> · 已经{stored}</span>}
    </p>
  );
}

function FollowOutcome({ run }: { run: FollowTask }) {
  if (run.state.status === "running") return null;
  const { status, message, result, written, awaitingConfirm } = run.state;
  return (
    <>
      {message && <p className={status === "failed" ? "x-text-danger" : undefined}>{message}</p>}
      {result && (
        <p className="x-run-result num">
          <KindResult label={KIND_LABEL.follower} kind={result.follower} baseline={result.previousTakenAt === null} />
          <KindResult label={KIND_LABEL.following} kind={result.following} baseline={result.previousTakenAt === null} />
          {status === "ok" && !written && !awaitingConfirm && <span className="x-run-note">{run.purpose === "trial" ? "已作废" : "没有写入"}</span>}
        </p>
      )}
      {awaitingConfirm && (
        <Link href={collectUrl(run.accountId)} className="x-outline-button x-run-button">
          看结果并确认
        </Link>
      )}
    </>
  );
}

/** 和上一次快照比的增减，第一次写人数。人数的明细在悬停提示里，可能不全时直接写出来。 */
function KindResult({ label, kind, baseline }: { label: string; kind: TrialKind; baseline: boolean }) {
  const counts = `拉到 ${formatExact(kind.fetched)} / 资料 ${formatExact(kind.reported)}${kind.previousGap === null ? "" : `，上次缺 ${formatExact(kind.previousGap)}`}`;
  return (
    <span title={kind.refollowed > 0 ? `${counts}；其中取关后又关注 ${formatExact(kind.refollowed)}` : counts}>
      {label} {baseline ? formatCount(kind.fetched) : <Deltas up={kind.followed + kind.refollowed} down={kind.unfollowed} />}
      {!kind.complete && (
        <span className="x-text-danger">
          {" "}
          <FiAlertTriangle aria-hidden /> 可能不全：{counts}
        </span>
      )}
    </span>
  );
}

/** 照原来的方式再来一次：试跑还是试跑，全量扫描还是全量扫描。 */
function Retry({ run, reload }: { run: CollectRun; reload: () => void }) {
  const { busy, error, run: act } = useAction(reload);
  const base = `/collector/accounts/${run.accountId}`;
  const again = () =>
    run.kind === "posts"
      ? sendJson("POST", `${base}/posts/sync`, { full: run.purpose === "full" } satisfies PostSyncBody)
      : sendJson("POST", run.purpose === "trial" ? `${base}/trial` : `${base}/auto/now`);
  return (
    <>
      <button type="button" className="x-outline-button x-run-button" disabled={busy} onClick={() => act(again)}>
        重试
      </button>
      {error && <p className="x-form-error">{error}</p>}
    </>
  );
}
