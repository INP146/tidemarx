import { type ReactNode, useEffect, useState } from "react";
import { FiAlertTriangle, FiCheck, FiClock, FiLoader, FiSkipForward, FiX } from "react-icons/fi";
import { Link } from "wouter";
import { type CollectProgress, type CollectRun, type CollectRunPage, DATA_KINDS, type DataKind, type PostSyncBody, type TrialKind, type TrialResult } from "../../shared/collector";
import { sendJson, useApi } from "../api";
import { collectUrl, Deltas, Empty, ErrorBox, FilterPills, Header, KIND_LABEL, Loading, Pager, Section } from "../components";
import { formatCount, formatDuration, formatExact, formatTime } from "../format";
import { choiceParam, offsetParam, queryChoice, queryOffset, useQuery } from "../history";
import { AccountAvatar, AccountName } from "../profiles";
import { useAction } from "../collect/schedule";

// 任务中心：每一类采集的每一次运行，进行中的显示进度，失败的可以重试。数据见 GET /api/collector/runs。

type FollowTask = Extract<CollectRun, { kind: "follows" }>;
type PostTask = Extract<CollectRun, { kind: "posts" }>;

/** 有任务在跑时快速刷新看进度；没有时也慢慢刷新，定时采集开始了能看到。 */
const POLL_RUNNING_MS = 3000;
const POLL_IDLE_MS = 15000;
/** 这么久没有新进展，提示多半在等 X 的限流（twscrape 遇到限流会等窗口结束）。 */
const STALL_MS = 2 * 60_000;
const PAGE_SIZE = 50;

const PURPOSE_LABEL: Record<CollectRun["purpose"], string> = { trial: "试跑", scheduled: "定时采集", manual: "手动同步", full: "全量扫描" };
const KIND_NAME: Record<DataKind, string> = { follows: "关注", posts: "帖子" };
const VIA_LABEL: Record<CollectRun["via"], string> = { alt: "用小号", self: "用自己的号" };

const KINDS = ["all", ...DATA_KINDS] as const;
const KIND_OPTIONS = KINDS.map((value) => ({ value, label: value === "all" ? "全部" : KIND_NAME[value] }));
const STATES = ["all", "failed"] as const;
const STATE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "failed", label: "失败的" },
] as const;

/** 筛选和翻页在地址里（`?kind=&state=&offset=`）。 */
export function TasksPage() {
  const [nonce, setNonce] = useState(0);
  const reload = () => setNonce((n) => n + 1);
  const [query, setQuery] = useQuery();
  const kind = queryChoice(query.get("kind"), KINDS);
  const state = queryChoice(query.get("state"), STATES);
  const offset = queryOffset(query.get("offset"));
  const runs = useApi<CollectRunPage>(`/collector/runs?offset=${offset}&limit=${PAGE_SIZE}${kind === "all" ? "" : `&kind=${kind}`}${state === "failed" ? "&failed=1" : ""}`, nonce);
  const running = runs.status === "ok" && runs.data.items.some((r) => r.state.status === "running");
  useEffect(() => {
    const timer = setInterval(() => setNonce((n) => n + 1), running ? POLL_RUNNING_MS : POLL_IDLE_MS);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <>
      <Header title="任务" subtitle="自动采集的每一次运行" />
      <div className="x-filters x-task-filters">
        <FilterPills label="类别" value={kind} options={KIND_OPTIONS} onChange={(v) => setQuery({ kind: choiceParam(v, KINDS), offset: undefined })} />
        <FilterPills label="结果" value={state} options={STATE_OPTIONS} onChange={(v) => setQuery({ state: choiceParam(v, STATES), offset: undefined })} />
      </div>
      {runs.status === "loading" && <Loading />}
      {runs.status === "error" && <ErrorBox message={runs.message} />}
      {runs.status === "ok" &&
        (runs.data.total === 0 ? (
          <Empty>
            {kind !== "all" || state !== "all" ? (
              "没有符合条件的采集记录。"
            ) : (
              <>
                还没有采集记录。在<Link href="/accounts">账号</Link>里打开某个账号的采集后，每一次都会出现在这里。
              </>
            )}
          </Empty>
        ) : (
          <>
            <TaskLists runs={runs.data.items} reload={reload} />
            <Pager offset={offset} pageSize={PAGE_SIZE} total={runs.data.total} onChange={(v) => setQuery({ offset: offsetParam(v) })} />
          </>
        ))}
    </>
  );
}

function TaskLists({ runs, reload }: { runs: CollectRun[]; reload: () => void }) {
  const active = runs.filter((r) => r.state.status === "running");
  const done = runs.filter((r) => r.state.status !== "running");
  return (
    <>
      {active.length > 0 && (
        <Section title="进行中">
          <div className="x-tasks">
            {active.map((r) => (r.kind === "posts" ? <RunningSync key={r.runId} run={r} /> : <RunningTask key={r.runId} run={r} />))}
          </div>
        </Section>
      )}
      {done.length > 0 && (
        <Section title="已结束">
          <div className="x-tasks">
            {done.map((r) => (
              <FinishedTask key={r.runId} run={r} reload={reload} />
            ))}
          </div>
        </Section>
      )}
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
          {KIND_NAME[run.kind]} · {PURPOSE_LABEL[run.purpose]} · {VIA_LABEL[run.via]}
        </span>
        <span className="x-task-time">{status}</span>
      </div>
    </div>
  );
}

/** 帖子的同步没有总数可比：X 不说还有多少，只写翻到哪了。 */
function RunningSync({ run }: { run: PostTask }) {
  if (run.state.status !== "running") return null;
  const { queued, waitingUntil, failures } = run.state;
  return (
    <article className="x-task is-running">
      <TaskHead run={run} icon={waitingUntil ? <FiClock aria-label="等待中" /> : <FiLoader className="x-spin" aria-label="进行中" />} status={<>{formatTime(run.startedAt)} 开始</>} />
      <div className="x-task-body">
        <p>{syncNumbers(run)}</p>
        {waitingUntil ? (
          <p className="x-task-note">
            <FiClock aria-hidden /> {failures > 0 ? `连续出错 ${failures} 次` : "被 X 限流了"}，{formatTime(waitingUntil)} 从停下的地方继续。
          </p>
        ) : (
          queued && <p className="muted">排队中：小号一次只做一件事，轮到它就接着翻。</p>
        )}
      </div>
    </article>
  );
}

const syncNumbers = (run: PostTask) => `翻了 ${formatCount(run.pages)} 页，看到 ${formatCount(run.itemsSeen)} 条，新存下 ${formatCount(run.itemsNew)} 条`;

function RunningTask({ run }: { run: FollowTask }) {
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

function FinishedTask({ run, reload }: { run: CollectRun; reload: () => void }) {
  if (run.state.status === "running") return null;
  const { state } = run;
  const icon =
    state.status === "ok" || state.status === "partial" ? (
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
        <div className="x-task-badges">{run.kind === "posts" ? <SyncBadge run={run} /> : <OutcomeBadge run={run} />}</div>
        {state.message && <p className={state.status === "failed" ? "x-text-danger" : "muted"}>{state.message}</p>}
        {run.kind === "posts" ? run.pages > 0 && <p>{syncNumbers(run)}</p> : "result" in run.state && run.state.result && <ResultLine result={run.state.result} />}
        {/* 之后又跑过的不用再试。 */}
        {state.status === "failed" && run.latest && <Retry run={run} reload={reload} />}
      </div>
    </article>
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
    <div>
      <button type="button" className="x-outline-button" disabled={busy} onClick={() => act(again)}>
        重试
      </button>
      {error && <p className="x-form-error">{error}</p>}
    </div>
  );
}

function SyncBadge({ run }: { run: PostTask }) {
  switch (run.state.status) {
    case "ok":
      return <span className="x-badge is-on">同步完了</span>;
    case "partial":
      return <span className="x-badge is-warn">部分完成</span>;
    case "failed":
      return <span className="x-badge is-danger">{run.itemsNew > 0 ? "没翻完，已经拉到的存下了" : "失败"}</span>;
    case "skipped":
      return <span className="x-badge">跳过</span>;
    case "running":
      return null;
  }
}

function OutcomeBadge({ run }: { run: FollowTask }) {
  if (run.state.status === "running") return null;
  const { state } = run;
  if (state.status === "failed") return <span className="x-badge is-danger">失败，没有写入</span>;
  if (state.status === "skipped") return <span className="x-badge">跳过</span>;
  if (state.written) return <span className="x-badge is-on">已写入快照</span>;
  if (state.awaitingConfirm)
    return (
      <Link href={collectUrl(run.accountId)} className="x-badge is-warn">
        等确认 · 去看结果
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
          · 拉到 {formatExact(kind.fetched)} / 资料 {formatExact(kind.reported)}
          {kind.previousGap !== null && ` · 上次缺 ${formatExact(kind.previousGap)}`}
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
