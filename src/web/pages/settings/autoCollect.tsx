import { Menu } from "@base-ui/react/menu";
import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { type ReactNode, useState } from "react";
import { FiAlertTriangle, FiCheck, FiChevronDown, FiMoreHorizontal } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import {
  type AutoCollect,
  type AutoCollectBody,
  COLLECT_INTERVALS,
  COLLECT_JITTERS,
  type CollectVia,
  type CollectorLogin,
  type TrialKind,
  type TrialResult,
} from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { Deltas, KIND_LABEL } from "../../components";
import { formatCount, formatDate, formatTime } from "../../format";
import { AccountAvatar } from "../../profiles";
import { DeleteAccountDialog } from "./deleteAccountDialog";
import { Notice } from "./parts";

const INTERVAL_ITEMS = COLLECT_INTERVALS.map((h) => ({ value: h, label: `每 ${h} 小时` }));
const JITTER_ITEMS = COLLECT_JITTERS.map((p) => ({ value: p, label: p === 0 ? "准点" : `浮动 ±${p}%` }));
const VIA_LABEL: Record<CollectVia, string> = { alt: "用小号", self: "用它自己的号" };

/** 用 via 这个池采这个账号现在还缺什么；能采时为空。 */
function sourceBlocker(via: CollectVia, account: AccountSummary, login: CollectorLogin | undefined, alts: CollectorLogin[]): string | null {
  if (via === "self") {
    if (!login) return `还没有添加 @${account.username} 自己的采集账号`;
    if (login.status === "invalid") return `@${account.username} 的 cookie 失效了，先在下面更新`;
    return null;
  }
  if (alts.length === 0) return "还没有小号，先在下面添加一个";
  if (alts.every((l) => l.status === "invalid")) return "小号的 cookie 都失效了，先在下面更新";
  return null;
}

export function AutoCollectRow(props: {
  account: AccountSummary;
  auto: AutoCollect;
  /** 这个账号自己的采集账号（self），没有为空。 */
  login?: CollectorLogin;
  alts: CollectorLogin[];
  workerUp: boolean;
  reload: () => void;
}) {
  const { account, auto, login, alts, workerUp, reload } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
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
  const schedule = { via: auto.via, intervalHours: auto.intervalHours, jitterPercent: auto.jitterPercent };

  // 打开需要：采集服务在运行，并且选的池能用（小号池里有可用的号；self 有这个账号自己的、cookie 还有效的登录）。关闭总是可以。
  const blocker = !workerUp ? "采集服务没有运行" : sourceBlocker(auto.via, account, login, alts);
  // 开着时换池，后端会先检查新池；关着时换池只是记下，打开时再检查。
  const viaItems = (["alt", "self"] as const).map((v) => ({
    value: v,
    label: VIA_LABEL[v],
    disabled: v !== auto.via && enabled && (!workerUp || sourceBlocker(v, account, login, alts) !== null),
  }));

  return (
    <div className="x-auto">
      <div className="x-auto-row">
        <AccountAvatar userId={account.id} name={account.displayName || account.username} />
        <div className="x-auto-copy">
          <strong>{account.displayName || account.username}</strong>
          <span className="muted">@{account.username}</span>
          <span className="x-auto-status">{autoStatus(auto, enabled ? null : blocker, account.snapshots === 0)}</span>
        </div>
        <div className="x-auto-schedule">
          <ChoiceSelect
            label="用哪个号采集"
            items={viaItems}
            value={auto.via}
            disabled={busy}
            onChange={(v) => void save({ ...schedule, enabled, via: v })}
          />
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
        <div className="x-auto-end">
          <Switch.Root
            className="x-switch"
            checked={enabled}
            disabled={busy || (!enabled && blocker !== null)}
            onCheckedChange={(checked) => void save({ ...schedule, enabled: checked })}
            aria-label={`@${account.username} 的自动采集`}
          >
            <Switch.Thumb className="x-switch-thumb" />
          </Switch.Root>
          {/* 不再追踪是少用、删了就没了的操作，收进菜单，再经确认对话框。只有还没有快照的账号能删。 */}
          <Menu.Root>
            <Menu.Trigger className="x-icon-button" aria-label={`@${account.username} 的更多操作`} disabled={busy}>
              <FiMoreHorizontal />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className="x-overview-select-positioner" align="end" sideOffset={4}>
                <Menu.Popup className="x-overview-select-popup x-overview-select-list">
                  {account.snapshots === 0 ? (
                    <Menu.Item className="x-overview-select-item x-text-danger" onClick={() => setDeleting(true)}>
                      不再追踪
                    </Menu.Item>
                  ) : (
                    <Menu.Item className="x-overview-select-item" disabled>
                      已经有快照，不能在这里删除
                    </Menu.Item>
                  )}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </div>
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
      <DeleteAccountDialog
        account={account}
        open={deleting}
        onOpenChange={setDeleting}
        onDone={() => {
          setDeleting(false);
          reload();
        }}
      />
    </div>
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
        <dd className="num">{formatCount(kind.fetched)}</dd>
        <dt>资料显示</dt>
        <dd className="num">{formatCount(kind.reported)}</dd>
        <dt>缺口</dt>
        <dd>
          <span className="num">{formatCount(kind.reported - kind.fetched)}</span>
          {kind.previousGap !== null && <span className="muted"> · 上次 {formatCount(kind.previousGap)}</span>}
        </dd>
        {!baseline && (
          <>
            <dt>变化</dt>
            <dd>
              <Deltas up={kind.followed} down={kind.unfollowed} />
              {kind.refollowed > 0 && <span className="muted"> · 取关后又关注 {formatCount(kind.refollowed)}</span>}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

/** 自动采集那一行的下拉选择（用哪个号、间隔、浮动）。 */
function ChoiceSelect<T extends number | string>(props: {
  label: string;
  items: { value: T; label: string; disabled?: boolean }[];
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
                <Select.Item key={i.value} value={i.value} disabled={i.disabled} className="x-overview-select-item">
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
