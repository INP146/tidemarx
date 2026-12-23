import type { ReactNode } from "react";
import { FiAlertTriangle, FiCheck } from "react-icons/fi";
import type { AutoCollect, AutoCollectBody, TrialKind, TrialResult } from "../../shared/collector";
import { sendJson } from "../api";
import { Deltas, KIND_LABEL } from "../components";
import { formatCount, formatExact, formatDate, formatTime } from "../format";
import { Notice } from "../pages/settings/parts";
import { KindRow, KindSwitch, type Schedule, ScheduleSelects, scheduleOf, scheduleText, sourceBlocker, type Sources, useAction } from "./schedule";

/** 关注的自动采集：开关和间隔、试跑结果和确认、现在就采集。 */
export function FollowCollect({ auto, sources, reload }: { auto: AutoCollect; sources: Sources; reload: () => void }) {
  const { busy, error, run } = useAction(reload);
  const base = `/collector/accounts/${auto.accountId}`;
  const { phase } = auto;
  const enabled = phase.kind !== "off";
  const trial = phase.kind === "trial" ? phase.trial : null;
  const schedule = scheduleOf(auto);
  const save = (on: boolean, s: Schedule) => run(() => sendJson("PUT", `${base}/auto`, { enabled: on, ...s } satisfies AutoCollectBody));
  const retry = () => run(() => sendJson("POST", `${base}/trial`));

  return (
    <KindRow
      label="关注"
      status={autoStatus(auto, enabled ? null : sourceBlocker(auto.via, sources), sources.account.snapshots === 0)}
      enabled={enabled}
      via={auto.via}
      sources={sources}
      busy={busy}
      control={<KindSwitch label="关注" enabled={enabled} via={auto.via} sources={sources} busy={busy} onToggle={(on) => save(on, schedule)} />}
      onVia={(via) => save(enabled, { ...schedule, via })}
      options={<ScheduleSelects schedule={schedule} busy={busy} onChange={(s) => save(enabled, s)} />}
    >
      {trial?.status === "ready" && <TrialPanel result={trial.result} busy={busy} onConfirm={() => run(() => sendJson("POST", `${base}/trial/confirm`))} onRetry={retry} />}
      {(trial?.status === "failed" || phase.kind === "on") && (
        <div className="x-kind-actions">
          {trial ? (
            <button type="button" className="x-outline-button" disabled={busy} onClick={retry}>
              重新试跑
            </button>
          ) : (
            <button type="button" className="x-outline-button" disabled={busy || auto.running} onClick={() => run(() => sendJson("POST", `${base}/auto/now`))}>
              现在采集
            </button>
          )}
        </div>
      )}
      {error && <p className="x-form-error">{error}</p>}
    </KindRow>
  );
}

/** 开关下面那一行说明：现在处在哪一步。 */
function autoStatus(auto: AutoCollect, blocker: string | null, noSnapshot: boolean): ReactNode {
  const last = auto.lastRun && (
    <>
      上次 {formatTime(auto.lastRun.at)}
      {auto.lastRun.status === "ok" ? (
        " 成功"
      ) : auto.lastRun.status === "skipped" ? (
        <span className="muted"> 跳过{auto.lastRun.message ? `：${auto.lastRun.message}` : ""}</span>
      ) : (
        <span className="x-text-danger"> 失败{auto.lastRun.message ? `：${auto.lastRun.message}` : ""}</span>
      )}
    </>
  );
  switch (auto.phase.kind) {
    case "off":
      if (noSnapshot) return blocker ? `还没有快照 · ${blocker}` : "还没有快照：打开后第一次采集确认就是起点，也可以导入它的归档";
      return blocker ?? `关闭，只靠导入归档（打开后${auto.via === "alt" ? "用小号拉，它自己不发请求" : "用它自己的号拉"}）`;
    case "on":
      return (
        <>
          {scheduleText(auto)} · 下次 {formatTime(auto.phase.nextRunAt)}
          {auto.running ? " · 正在采集…" : last && <> · {last}</>}
        </>
      );
    case "trial": {
      const t = auto.phase.trial;
      if (t.status === "running") return `正在试跑（${formatTime(t.startedAt)} 开始），只比对不写入…`;
      if (t.status === "failed") return <span className="x-text-danger">试跑失败：{t.message}</span>;
      return "试跑完成，确认结果后开始定时采集";
    }
  }
}

function TrialPanel(props: { result: TrialResult; busy: boolean; onConfirm: () => void; onRetry: () => void }) {
  const { result } = props;
  const complete = result.follower.complete && result.following.complete;
  return (
    <div className="x-trial">
      <p className="muted">
        {result.previousTakenAt === null
          ? `${formatTime(result.takenAt)} 拉到的列表（还没写入）。这个账号还没有快照，确认后这次就是追踪的起点：`
          : `${formatTime(result.takenAt)} 拉到的列表，和 ${formatDate(result.previousTakenAt)} 的快照比对（还没写入）：`}
      </p>
      <div className="x-trial-grid">
        <TrialKindCard label={KIND_LABEL.follower} kind={result.follower} baseline={result.previousTakenAt === null} />
        <TrialKindCard label={KIND_LABEL.following} kind={result.following} baseline={result.previousTakenAt === null} />
      </div>
      {!complete && (
        <Notice tone="warn" title="列表可能不全，确认前先看一眼">
          拉到的人数比资料里的少得多。少几个是正常的（被封、停用的号计数里还算着，列表里不返回）；如果取关的人数也异常地多，多半是列表被截断了，照这个结果写入，缺的人会被记成取关。
          可以过一会儿重新试跑；确认后，以后每次采集的缺口都和这次比，突然变大就不写入。
        </Notice>
      )}
      <div className="x-auto-actions">
        <button type="button" className="x-solid-button" disabled={props.busy} onClick={props.onConfirm}>
          确认，开始定时采集
        </button>
        <button type="button" className="x-outline-button" disabled={props.busy} onClick={props.onRetry}>
          重新试跑
        </button>
      </div>
    </div>
  );
}

function TrialKindCard({ label, kind, baseline }: { label: string; kind: TrialKind; baseline: boolean }) {
  return (
    <div className="x-trial-card">
      <div className="x-trial-head">
        <strong>{label}</strong>
        {kind.complete ? (
          <span className="x-badge is-on">
            <FiCheck aria-hidden /> 人数正常
          </span>
        ) : (
          <span className="x-badge is-danger">
            <FiAlertTriangle aria-hidden /> 可能不全
          </span>
        )}
      </div>
      <dl className="x-trial-stats">
        <dt>拉到</dt>
        <dd className="num">{formatExact(kind.fetched)}</dd>
        <dt>资料显示</dt>
        <dd className="num">{formatExact(kind.reported)}</dd>
        <dt>缺口</dt>
        <dd>
          <span className="num">{formatExact(kind.reported - kind.fetched)}</span>
          {kind.previousGap !== null && <span className="muted"> · 上次 {formatExact(kind.previousGap)}</span>}
        </dd>
        {!baseline && (
          <>
            <dt>变化</dt>
            <dd>
              <Deltas up={kind.followed + kind.refollowed} down={kind.unfollowed} />
              {kind.refollowed > 0 && <span className="muted"> · 其中取关后又关注 {formatCount(kind.refollowed)}</span>}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

