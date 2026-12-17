import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { type ReactNode, useState } from "react";
import { FiAlertTriangle, FiCheck, FiChevronDown } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import {
  type AutoCollect,
  type AutoCollectBody,
  COLLECT_INTERVALS,
  COLLECT_JITTERS,
  type CollectorLogin,
  type TrialKind,
  type TrialResult,
} from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { Avatar, Deltas, KIND_LABEL } from "../../components";
import { formatCount, formatDate, formatTime } from "../../format";
import { Notice } from "./parts";

const INTERVAL_ITEMS = COLLECT_INTERVALS.map((h) => ({ value: h, label: `每 ${h} 小时` }));
const JITTER_ITEMS = COLLECT_JITTERS.map((p) => ({ value: p, label: p === 0 ? "准点" : `浮动 ±${p}%` }));

export function AutoCollectRow(props: { account: AccountSummary; auto: AutoCollect; login?: CollectorLogin; workerUp: boolean; reload: () => void }) {
  const { account, auto, login, workerUp, reload } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = auto.phase.kind !== "off";

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const base = `/collector/accounts/${account.id}`;
  const save = (body: AutoCollectBody) => run(() => sendJson("PUT", `${base}/auto`, body));
  const schedule = { intervalHours: auto.intervalHours, jitterPercent: auto.jitterPercent };

  // 打开需要：采集服务在运行，并且有这个账号自己的、cookie 还有效的采集账号。关闭总是可以。
  const blocker = !workerUp
    ? "采集服务没有运行"
    : !login
      ? `还没有添加 @${account.username} 自己的采集账号`
      : login.status === "invalid"
        ? "采集账号的 cookie 失效了，先在下面更新"
        : null;

  return (
    <div className="x-auto">
      <div className="x-auto-row">
        <Avatar name={account.displayName || account.username} />
        <div className="x-auto-copy">
          <strong>{account.displayName || account.username}</strong>
          <span className="muted">@{account.username}</span>
          <span className="x-auto-status">{autoStatus(auto, enabled ? null : blocker)}</span>
        </div>
        <div className="x-auto-schedule">
          <ChoiceSelect
            label="采集间隔"
            items={INTERVAL_ITEMS}
            value={auto.intervalHours}
            disabled={busy}
            onChange={(h) => void save({ ...schedule, enabled, intervalHours: h })}
          />
          <ChoiceSelect
            label="采集时间的随机浮动"
            items={JITTER_ITEMS}
            value={auto.jitterPercent}
            disabled={busy}
            onChange={(p) => void save({ ...schedule, enabled, jitterPercent: p })}
          />
        </div>
        <Switch.Root
          className="x-switch"
          checked={enabled}
          disabled={busy || (!enabled && blocker !== null)}
          onCheckedChange={(checked) => void save({ ...schedule, enabled: checked })}
          aria-label={`@${account.username} 的自动采集`}
        >
          <Switch.Thumb className="x-switch-thumb" />
        </Switch.Root>
      </div>
      {auto.phase.kind === "trial" && auto.phase.trial.status === "ready" && (
        <TrialPanel
          result={auto.phase.trial.result}
          busy={busy}
          onConfirm={() => void run(() => sendJson("POST", `${base}/trial/confirm`))}
          onRetry={() => void run(() => sendJson("POST", `${base}/trial`))}
        />
      )}
      {auto.phase.kind === "trial" && auto.phase.trial.status === "failed" && (
        <div className="x-auto-actions">
          <button type="button" className="x-outline-button" disabled={busy} onClick={() => void run(() => sendJson("POST", `${base}/trial`))}>
            重新试跑
          </button>
        </div>
      )}
      {error && <p className="x-form-error">{error}</p>}
    </div>
  );
}

/** 开关下面那一行说明：现在处在哪一步。 */
function autoStatus(auto: AutoCollect, blocker: string | null): ReactNode {
  const last = auto.lastRun && (
    <>
      上次 {formatTime(auto.lastRun.at)}
      {auto.lastRun.ok ? " 成功" : <span className="x-text-danger"> 失败{auto.lastRun.message ? `：${auto.lastRun.message}` : ""}</span>}
    </>
  );
  switch (auto.phase.kind) {
    case "off":
      return blocker ?? "关闭，只靠导入归档";
    case "on":
      return (
        <>
          {auto.jitterPercent > 0 ? "约" : ""}每 {auto.intervalHours} 小时 · 下次 {formatTime(auto.phase.nextRunAt)}
          {last && <> · {last}</>}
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
        {formatTime(result.takenAt)} 拉到的列表，和 {formatDate(result.previousTakenAt)} 的快照比对（还没写入）：
      </p>
      <div className="x-trial-grid">
        <TrialKindCard label={KIND_LABEL.follower} kind={result.follower} />
        <TrialKindCard label={KIND_LABEL.following} kind={result.following} />
      </div>
      {!complete && (
        <Notice tone="danger" title="列表可能不全，不能确认">
          拉到的人数和资料里的人数对不上。照这个结果写入，缺的人会被记成取关。可以过一会儿重新试跑；一直对不上的话，这个账号先只靠导入归档。
        </Notice>
      )}
      <div className="x-auto-actions">
        <button type="button" className="x-solid-button" disabled={props.busy || !complete} onClick={props.onConfirm}>
          确认，开始定时采集
        </button>
        <button type="button" className="x-outline-button" disabled={props.busy} onClick={props.onRetry}>
          重新试跑
        </button>
      </div>
    </div>
  );
}

function TrialKindCard({ label, kind }: { label: string; kind: TrialKind }) {
  return (
    <div className="x-trial-card">
      <div className="x-trial-head">
        <strong>{label}</strong>
        {kind.complete ? (
          <span className="x-badge is-on">
            <FiCheck aria-hidden /> 人数吻合
          </span>
        ) : (
          <span className="x-badge is-danger">
            <FiAlertTriangle aria-hidden /> 人数不符
          </span>
        )}
      </div>
      <dl className="x-trial-stats">
        <dt>拉到</dt>
        <dd className="num">{formatCount(kind.fetched)}</dd>
        <dt>资料显示</dt>
        <dd className="num">{formatCount(kind.reported)}</dd>
        <dt>变化</dt>
        <dd>
          <Deltas up={kind.followed} down={kind.unfollowed} />
          {kind.refollowed > 0 && <span className="muted"> · 取关后又关注 {formatCount(kind.refollowed)}</span>}
        </dd>
      </dl>
    </div>
  );
}

/** 自动采集那一行的下拉选择（间隔、浮动）。 */
function ChoiceSelect<T extends number>(props: {
  label: string;
  items: { value: T; label: string }[];
  value: T;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  const { items, onChange } = props;
  return (
    <Select.Root<T> items={items} value={props.value} onValueChange={(next) => next !== null && onChange(next)} disabled={props.disabled} modal={false}>
      <Select.Trigger className="x-overview-select x-auto-select" aria-label={props.label}>
        <Select.Value />
        <Select.Icon>
          <FiChevronDown aria-hidden />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="x-overview-select-positioner" align="end" sideOffset={6} alignItemWithTrigger={false}>
          <Select.Popup className="x-overview-select-popup">
            <Select.List className="x-overview-select-list">
              {items.map((i) => (
                <Select.Item key={i.value} value={i.value} className="x-overview-select-item">
                  <Select.ItemText>{i.label}</Select.ItemText>
                  <Select.ItemIndicator className="x-overview-select-indicator">
                    <FiCheck aria-hidden />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
