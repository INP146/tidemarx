import { Switch } from "@base-ui/react/switch";
import { type ReactNode, useState } from "react";
import type { AccountSummary } from "../../shared/api";
import { type AutoCollect, COLLECT_INTERVALS, COLLECT_JITTERS, type CollectVia, type CollectorLogin, type PostGroup } from "../../shared/collector";
import { errorMessage } from "../api";
import { timeZoneLabel } from "../timeZone";
import { ChoiceSelect } from "../pages/settings/parts";

// 一个账号的某一类采集（关注、帖子）共用的部分：开关和用哪个号；以及关注的间隔、浮动、对齐。

export type Schedule = Pick<AutoCollect, "via" | "intervalHours" | "jitterPercent" | "alignToDay">;
export const scheduleOf = ({ via, intervalHours, jitterPercent, alignToDay }: Schedule): Schedule => ({ via, intervalHours, jitterPercent, alignToDay });

const INTERVAL_ITEMS = COLLECT_INTERVALS.map((h) => ({ value: h, label: `每 ${h} 小时` }));
/** 对齐到整点时浮动只往后推，标签跟着变。 */
const jitterItems = (aligned: boolean) =>
  COLLECT_JITTERS.map((p) => ({ value: p, label: p === 0 ? "准点" : aligned ? `往后浮动 ${p}%` : `浮动 ±${p}%` }));
/** 对齐到整点：设置的时区里 0 点起每隔一个间隔的整点（见 docs/architecture.md「时区」）。 */
const ALIGN_ITEMS = [
  { value: "free", label: "不对齐" },
  { value: "aligned", label: "对齐整点" },
] as const;
/** 对齐的整点，比如每 6 小时是“0、6、12、18 点”。 */
const slotHours = (interval: number) => `${Array.from({ length: 24 / interval }, (_, k) => k * interval).join("、")} 点`;
const VIA_LABEL: Record<CollectVia, string> = { alt: "用小号", self: "用它自己的号" };

export const scheduleText = (s: Schedule) =>
  s.alignToDay
    ? `每 ${s.intervalHours} 小时，对齐 ${slotHours(s.intervalHours)}${s.jitterPercent > 0 ? "之后" : ""}`
    : `${s.jitterPercent > 0 ? "约" : ""}每 ${s.intervalHours} 小时`;

/** 采这个账号能用的号，和采集服务的状态。 */
export interface Sources {
  account: AccountSummary;
  /** 这个账号自己的采集账号（self），没有为空。 */
  login?: CollectorLogin;
  alts: CollectorLogin[];
  workerUp: boolean;
}

/** 用 via 这个池采这个账号现在还缺什么；能采时为空。 */
export function sourceBlocker(via: CollectVia, { account, login, alts, workerUp }: Sources): string | null {
  if (!workerUp) return "采集服务没有运行";
  if (via === "self") {
    if (!login) return `还没有添加 @${account.username} 自己的采集账号，先去设置里添加`;
    if (login.status === "invalid") return `@${account.username} 的 cookie 失效了，先去设置里更新`;
    return null;
  }
  if (alts.length === 0) return "还没有小号，先去设置里添加一个";
  if (alts.every((l) => l.status === "invalid")) return "小号的 cookie 都失效了，先去设置里更新";
  return null;
}

/** 做一件会改设置的事：做的时候按钮都不能点，失败了显示原因。 */
export function useAction(done: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      done();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run: (action: () => Promise<unknown>) => void run(action) };
}

/** 某一类采集的开关。打开需要选的池能用；关闭总是可以。 */
export function KindSwitch(props: { label: string; enabled: boolean; via: CollectVia; sources: Sources; busy: boolean; onToggle: (enabled: boolean) => void }) {
  const { enabled, sources } = props;
  return (
    <Switch.Root
      className="x-switch"
      checked={enabled}
      disabled={props.busy || (!enabled && sourceBlocker(props.via, sources) !== null)}
      onCheckedChange={props.onToggle}
      aria-label={`采集 @${sources.account.username} 的${props.label}`}
    >
      <Switch.Thumb className="x-switch-thumb" />
    </Switch.Root>
  );
}

/** 帖子在哪个同步分组、多久一轮。名字里已经写了周期的（升级时自动建的“每 12 小时”）不重复。 */
export const groupText = ({ name, intervalHours }: PostGroup) => (name === `每 ${intervalHours} 小时` ? name : `${name}，${intervalHours} 小时一轮`);

/** 某一类采集的一行：左边是哪一类和状态，右边 control 是开关（帖子没有，在 options 里选分组）；下面是选项，关着时也能先设好：打开就按它们开始第一次。options 是用哪个号右边的其他选项。 */
export function KindRow(props: {
  label: string;
  status: ReactNode;
  enabled: boolean;
  via: CollectVia;
  sources: Sources;
  busy: boolean;
  control?: ReactNode;
  onVia: (via: CollectVia) => void;
  options?: ReactNode;
  children?: ReactNode;
}) {
  const { enabled, sources, busy } = props;
  // 开着时换池，后端会先检查新池；关着时换池只是记下，打开时再检查。
  const viaItems = (["alt", "self"] as const).map((v) => ({
    value: v,
    label: VIA_LABEL[v],
    disabled: v !== props.via && enabled && sourceBlocker(v, sources) !== null,
  }));
  return (
    <div className="x-kind">
      <div className="x-kind-head">
        <div>
          <strong>{props.label}</strong>
          <span className="x-auto-status">{props.status}</span>
        </div>
        {props.control}
      </div>
      <div className="x-auto-schedule">
        <ChoiceSelect label="用哪个号采集" items={viaItems} value={props.via} disabled={busy} onChange={props.onVia} />
        {props.options}
      </div>
      {props.children}
    </div>
  );
}

/** 关注什么时候采：间隔、浮动、对齐。 */
export function ScheduleSelects({ schedule, busy, onChange }: { schedule: Schedule; busy: boolean; onChange: (schedule: Schedule) => void }) {
  const change = (part: Partial<Schedule>) => onChange({ ...schedule, ...part });
  return (
    <>
      <ChoiceSelect label="采集间隔" items={INTERVAL_ITEMS} value={schedule.intervalHours} disabled={busy} onChange={(intervalHours) => change({ intervalHours })} />
      <ChoiceSelect
        label="采集时间的随机浮动"
        items={jitterItems(schedule.alignToDay)}
        value={schedule.jitterPercent}
        disabled={busy}
        onChange={(jitterPercent) => change({ jitterPercent })}
      />
      <ChoiceSelect<(typeof ALIGN_ITEMS)[number]["value"]>
        label={`对齐到整点（${timeZoneLabel()}的 ${slotHours(schedule.intervalHours)}）`}
        items={[...ALIGN_ITEMS]}
        value={schedule.alignToDay ? "aligned" : "free"}
        disabled={busy}
        onChange={(v) => change({ alignToDay: v === "aligned" })}
      />
    </>
  );
}
