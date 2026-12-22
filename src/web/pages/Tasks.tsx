import { type ReactNode, useEffect, useState } from "react";
import { FiAlertTriangle, FiCheck, FiClock, FiLoader, FiSkipForward, FiX } from "react-icons/fi";
import { Link } from "wouter";
import type { CollectProgress, CollectRun, TrialKind, TrialResult } from "../../shared/collector";
import { useApi } from "../api";
import { Deltas, Empty, ErrorBox, Header, KIND_LABEL, Loading, Section } from "../components";
import { formatCount, formatDuration, formatTime } from "../format";
import { AccountAvatar, AccountName } from "../profiles";

// 任务中心：自动采集的每一次运行（试跑和定时采集），进行中的显示进度。数据见 GET /api/collector/runs。

/** 有任务在跑时快速刷新看进度；没有时也慢慢刷新，定时采集开始了能看到。 */
const POLL_RUNNING_MS = 3000;
const POLL_IDLE_MS = 15000;
/** 这么久没有新进展，提示多半在等 X 的限流（twscrape 遇到限流会等窗口结束）。 */
const STALL_MS = 2 * 60_000;
const LIMIT = 100;

const PURPOSE_LABEL: Record<CollectRun["purpose"], string> = { trial: "试跑", scheduled: "定时采集" };
const VIA_LABEL: Record<CollectRun["via"], string> = { alt: "用小号", self: "用自己的号" };

export function TasksPage() {
  const [nonce, setNonce] = useState(0);
  const runs = useApi<CollectRun[]>(`/collector/runs?limit=${LIMIT}`, nonce);
  const running = runs.status === "ok" && runs.data.some((r) => r.state.status === "running");
  useEffect(() => {
    const timer = setInterval(() => setNonce((n) => n + 1), running ? POLL_RUNNING_MS : POLL_IDLE_MS);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <>
      <Header title="任务" subtitle="自动采集的每一次运行" />
      {runs.status === "loading" && <Loading />}
      {runs.status === "error" && <ErrorBox message={runs.message} />}
      {runs.status === "ok" && <TaskLists runs={runs.data} />}
    </>
  );
}

function TaskLists({ runs }: { runs: CollectRun[] }) {
  const active = runs.filter((r) => r.state.status === "running");
  const done = runs.filter((r) => r.state.status !== "running");
  if (runs.length === 0) {
    return (
      <Empty>
        还没有采集记录。在<Link href="/settings">设置</Link>里打开某个账号的自动采集后，每次试跑和定时采集都会出现在这里。
      </Empty>
    );
  }
  return (
    <>
      {active.length > 0 && (
        <Section title="进行中">
          <div className="x-tasks">
            {active.map((r) => (
              <RunningTask key={r.runId} run={r} />
            ))}
          </div>
        </Section>
      )}
      <Section title="最近" aside={done.length >= LIMIT - active.length ? `最近 ${formatCount(done.length)} 次` : undefined}>
        {done.length === 0 ? (
          <Empty>还没有结束的采集。</Empty>
        ) : (
          <div className="x-tasks">
            {done.map((r) => (
              <FinishedTask key={r.runId} run={r} />
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

function TaskHead({ run, icon, status }: { run: CollectRun; icon: ReactNode; status: ReactNode }) {
  return (
    <div className="x-task-head">
      <span className="x-task-avatar">
        <AccountAvatar userId={run.accountId} name={run.username} />
        <span className="x-task-icon">{icon}</span>
      </span>
      <div className="x-task-copy">
        <AccountName userId={run.accountId} name={`@${run.username}`} />
        <span className="muted">
          {PURPOSE_LABEL[run.purpose]} · {VIA_LABEL[run.via]}
        </span>
        <span className="x-task-time">{status}</span>
      </div>
    </div>
  );
}

function RunningTask({ run }: { run: CollectRun }) {
  const progress = run.state.status === "running" ? run.state.progress : null;
  const queued = run.state.status === "running" && run.state.queued;
  const now = Date.now();
  const stalled = progress && now - Date.parse(progress.updatedAt) > STALL_MS;
  return (
    <article className="x-task is-running">
      <TaskHead
        run={run}
        icon={<FiLoader className="x-spin" aria-label="进行中" />}
        status={
          <>
            {formatTime(run.startedAt)} 开始 · 已运行 {formatDuration(now - Date.parse(run.startedAt))}
          </>
        }
      />
      <div className="x-task-body">
        {queued ? (
          <p className="muted">排队中：小号一次只采一个账号，前面的采完就轮到它。</p>
        ) : !progress ? (
          <p className="muted">已经开始，等采集服务报告进度…</p>
        ) : (
          <>
            <p className="muted">{phaseText(progress)}</p>
            <ProgressBar label={KIND_LABEL.follower} done={progress.followers} total={progress.reported?.followers} active={progress.phase === "followers"} finished={progress.phase === "following"} />
            <ProgressBar label={KIND_LABEL.following} done={progress.following} total={progress.reported?.following} active={progress.phase === "following"} finished={false} />
            {stalled && (
              <p className="x-task-note">
                <FiClock aria-hidden /> {formatDuration(now - Date.parse(progress.updatedAt))}没有新进展，多半在等 X 的限流窗口结束（最多等 20 分钟）。
              </p>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function phaseText(p: CollectProgress): string {
  switch (p.phase) {
    case "profile":
      return "正在读取资料…";
    case "followers":
      return "正在拉取关注者列表…";
    case "following":
      return "正在拉取关注列表…";
  }
}

/** 一种列表的进度：已拉人数 / 资料里的人数。资料里的人数会滞后，所以条最多画满，数字照实写。 */
function ProgressBar(props: { label: string; done: number; total: number | undefined; active: boolean; finished: boolean }) {
  const pending = !props.active && !props.finished && props.done === 0;
  const ratio = props.total ? Math.min(1, props.done / props.total) : props.finished ? 1 : 0;
  return (
    <div className={pending ? "x-progress is-pending" : "x-progress"}>
      <span className="x-progress-label">{props.label}</span>
      <span className="x-progress-track" role="progressbar" aria-label={`${props.label} 已拉人数`} aria-valuenow={props.done} aria-valuemax={props.total}>
        <span className="x-progress-fill" style={{ width: `${ratio * 100}%` }} />
      </span>
      <span className="x-progress-count num">
        {pending ? "等待" : formatCount(props.done)}
        {props.total !== undefined && !pending && <span className="muted"> / {formatCount(props.total)}</span>}
      </span>
    </div>
  );
}

function FinishedTask({ run }: { run: CollectRun }) {
  if (run.state.status === "running") return null;
  const { state } = run;
  const icon =
    state.status === "ok" ? (
      <FiCheck className="x-text-ok" aria-label="成功" />
    ) : state.status === "skipped" ? (
      <FiSkipForward className="muted" aria-label="跳过" />
    ) : (
      <FiX className="x-text-danger" aria-label="失败" />
    );
  return (
    <article className="x-task">
      <TaskHead
        run={run}
        icon={icon}
        status={
          <>
            {formatTime(run.startedAt)} · 用时 {formatDuration(Date.parse(state.finishedAt) - Date.parse(run.startedAt))}
          </>
        }
      />
      <div className="x-task-body">
        <div className="x-task-badges">
          <OutcomeBadge run={run} />
        </div>
        {state.message && <p className={state.status === "skipped" ? "muted" : "x-text-danger"}>{state.message}</p>}
        {state.result && <ResultLine result={state.result} />}
      </div>
    </article>
  );
}

function OutcomeBadge({ run }: { run: CollectRun }) {
  if (run.state.status === "running") return null;
  const { state } = run;
  if (state.status === "failed") return <span className="x-badge is-danger">失败，没有写入</span>;
  if (state.status === "skipped") return <span className="x-badge">跳过</span>;
  if (state.written) return <span className="x-badge is-on">已写入快照</span>;
  if (state.awaitingConfirm)
    return (
      <Link href="/settings" className="x-badge is-warn">
        等确认 · 去设置
      </Link>
    );
  return <span className="x-badge">{run.purpose === "trial" ? "试跑结果已作废" : "没有写入"}</span>;
}

/** 和上一次快照比对的结果：两种列表各一段。 */
function ResultLine({ result }: { result: TrialResult }) {
  const baseline = result.previousTakenAt === null;
  return (
    <dl className="x-task-result">
      <KindResult label={KIND_LABEL.follower} kind={result.follower} baseline={baseline} />
      <KindResult label={KIND_LABEL.following} kind={result.following} baseline={baseline} />
    </dl>
  );
}

function KindResult({ label, kind, baseline }: { label: string; kind: TrialKind; baseline: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {baseline ? <span className="muted">起点</span> : <Deltas up={kind.followed + kind.refollowed} down={kind.unfollowed} />}
        {kind.refollowed > 0 && <span className="muted"> · 其中取关后又关注 {formatCount(kind.refollowed)}</span>}
        <span className={kind.complete ? "muted" : "x-text-danger"}>
          {" "}
          · 拉到 {formatCount(kind.fetched)} / 资料 {formatCount(kind.reported)}
          {kind.previousGap !== null && ` · 上次缺 ${formatCount(kind.previousGap)}`}
          {!kind.complete && (
            <>
              {" "}
              <FiAlertTriangle aria-label="可能不全" />
            </>
          )}
        </span>
      </dd>
    </div>
  );
}
