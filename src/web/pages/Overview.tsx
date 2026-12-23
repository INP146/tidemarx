import { Select } from "@base-ui/react/select";
import { useRef, useState, type ReactNode } from "react";
import type { IconType } from "react-icons";
import { FiBarChart2, FiCalendar, FiCheck, FiChevronDown, FiTrendingUp, FiX } from "react-icons/fi";
import { Link } from "wouter";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { SnapshotTimeline } from "../aside";
import { gained, recentChanges } from "../changes";
import { ChangeBars, ChangeLegend, TrendChart, type TrendStyle } from "../charts";
import { ChangeList, Deltas, Empty, ErrorBox, FilterPills, Header, KIND_LABEL, Loading, personUrl, Section } from "../components";
import { formatCount, formatDate, formatExact, formatSigned, formatTime, formatWindow } from "../format";
import { DateRangePicker } from "../dateRangePicker";
import { intervalsInRange, presetRange, rangeBounds, snapshotDay, type DateRange } from "../overviewData";
import { AccountName } from "../profiles";
import { lastPerBucket, pickUnit, segmentIntervals } from "../segments";
import { browserTimeZone, currentTimeZone, timeZoneLabel } from "../timeZone";

const KINDS = ["follower", "following"] as const;
const METRICS = KINDS.map((value) => ({ value, label: `${KIND_LABEL[value]}人数` }));
const CHART_STYLES = [
  { value: "bar", label: "柱状图", icon: FiBarChart2 },
  { value: "line", label: "折线图", icon: FiTrendingUp },
] as const;
const RANGES = [
  { value: "7", label: "7D" },
  { value: "14", label: "2W" },
  { value: "28", label: "4W" },
  { value: "90", label: "3M" },
  { value: "365", label: "1Y" },
  { value: "all", label: "ALL" },
] as const;
type RangeChoice = (typeof RANGES)[number]["value"] | "custom";

export function OverviewPage({ account }: { account: AccountSummary }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  return (
    <>
      <AccountHeader account={account} />
      {snapshots.status === "loading" && <Loading />}
      {snapshots.status === "error" && <ErrorBox message={snapshots.message} />}
      {snapshots.status === "ok" && <Overview key={account.id} account={account} snapshots={snapshots.data} />}
    </>
  );
}

/**
 * 账号下各页共用的标题栏：概览页标题是账号名，其他页是页面名；下面一行是 @handle（点进详情页）和最近快照时间，返回箭头默认也去详情页。
 * 浏览器所在的时区和设置的不同时，时间后面标出是哪个时区（页面上的时间都按设置的时区，见 timeZone.ts）。
 */
export function AccountHeader({ account, section }: { account: AccountSummary; section?: string }) {
  return (
    <Header
      title={section ?? <AccountName userId={account.id} name={account.displayName || account.username} />}
      subtitle={
        <>
          <Link href={personUrl(account.id)}>@{account.username}</Link>
          {account.lastTakenAt && ` · 最近快照 ${formatTime(account.lastTakenAt)}`}
          {account.lastTakenAt && currentTimeZone() !== browserTimeZone() && `（${timeZoneLabel()}）`}
        </>
      }
      back={personUrl(account.id)}
    />
  );
}

function Overview({ account, snapshots }: { account: AccountSummary; snapshots: SnapshotChanges[] }) {
  const [kind, setKind] = useState<RelationKind>("follower");
  const [compare, setCompare] = useState(false);
  const [chartStyle, setChartStyle] = useState<TrendStyle>("bar");
  const [range, setRange] = useState<RangeChoice>("all");
  const [custom, setCustom] = useState<DateRange>();
  const allLatest = snapshots[0];
  const allOldest = snapshots.at(-1);
  const bounds = allLatest && allOldest ? { from: snapshotDay(allOldest.takenAt), to: snapshotDay(allLatest.takenAt) } : undefined;
  const dates = range === "custom" ? custom : range === "all" || !allLatest ? undefined : presetRange(allLatest, Number(range));
  const chartSnapshots = dates ? snapshots.filter((snapshot) => {
    const day = snapshotDay(snapshot.takenAt);
    return day >= dates.from && day <= dates.to;
  }) : snapshots;
  const latest = chartSnapshots[0];
  const oldest = chartSnapshots.at(-1);
  // 增减按区间算：和所选日子有重叠的区间都算（取并集，变化页的日期范围也是这样），所以首尾可能伸出范围一点。
  const intervals = intervalsInRange(snapshots, dates);
  const intervalEnd = intervals[0];
  const intervalStart = snapshots.find((s) => s.takenAt === intervals.at(-1)?.previousTakenAt);
  const period = intervalEnd && intervalStart ? formatWindow(intervalStart.takenAt, intervalEnd.takenAt) : null;
  // 图表按时间分段（segments.ts）：单位跟着范围长短选，频繁采集时合并，只有归档时一个区间一段。指标卡仍按区间累加。
  // 选了日期范围时按范围的长度（首尾两天都算），ALL 按数据实际的跨度。
  const chosen = dates && rangeBounds(dates);
  const span = chosen ? chosen.to - chosen.from : latest && oldest ? Date.parse(latest.takenAt) - Date.parse(oldest.takenAt) : 0;
  const unit = pickUnit(span);
  const segments = segmentIntervals(intervals, unit);
  const trendPoints = lastPerBucket(chartSnapshots, unit);
  const recent = recentChanges(snapshots);
  const secondary = kind === "follower" ? "following" : "follower";

  return (
    <>
      <section className="x-overview" aria-labelledby="account-overview-heading">
        <div className="x-overview-toolbar">
          <h2 id="account-overview-heading">账号概览</h2>
          <div className="x-overview-range-controls">
            {bounds ? (
              <DateRangePicker
                bounds={bounds}
                value={dates ? { from: dates.from > bounds.from ? dates.from : bounds.from, to: dates.to } : bounds}
                active={range === "custom"}
                onChange={(next) => {
                  setCustom(next);
                  setRange("custom");
                }}
              />
            ) : (
              <button className="x-pill x-overview-tool" type="button" aria-label="选择日期范围" disabled>
                <FiCalendar aria-hidden />
              </button>
            )}
            <FilterPills label="图表范围（截至最新快照）" hideLabel value={range} options={RANGES} onChange={setRange} />
          </div>
        </div>
        {range === "custom" && dates && <p className="x-overview-selected-range">{dates.from} – {dates.to}</p>}


        <div className="x-overview-chart x-overview-trend">
          <div className="x-overview-chart-head">
            <ChartSelect label="人数趋势指标" variant="metric" value={kind} options={METRICS} onChange={setKind} />
            <ChartSelect<RelationKind | "">
              label="对比指标"
              variant="secondary"
              placeholder="选择对比指标"
              value={compare ? secondary : ""}
              options={[{ value: "", label: "不对比" }, ...METRICS.filter((metric) => metric.value !== kind)]}
              onChange={(value) => setCompare(value !== "")}
            />
            <ChartSelect label="图表类型" variant="style" value={chartStyle} options={CHART_STYLES} onChange={setChartStyle} />
          </div>
          <div className="x-overview-plot">
            <TrendChart unit={unit} snapshots={trendPoints} kind={kind} secondary={compare ? secondary : undefined} style={chartStyle} />
          </div>
        </div>

        <div className="x-overview-changes">
          {KINDS.map((relation) => (
            <section key={relation} className="x-overview-chart">
              <div className="x-overview-chart-head">
                <h3>{KIND_LABEL[relation]}增减</h3>
                <ChangeLegend />
              </div>
              <div className="x-overview-plot">
                <ChangeBars unit={unit} segments={segments} kind={relation} range={chosen} />
              </div>
            </section>
          ))}
        </div>

        <dl className="x-overview-metrics" aria-label="账号指标">
          {KINDS.map((relation) => {
            const total = latest?.[relation].total;
            const up = intervals.reduce((sum, snapshot) => sum + gained(snapshot[relation]), 0);
            const down = intervals.reduce((sum, snapshot) => sum + snapshot[relation].unfollowed.length, 0);
            return <OverviewMetric key={relation} label={KIND_LABEL[relation]} value={total}
              change={period && <Deltas up={up} down={down} />}
              note={period ?? (latest && formatDate(latest.takenAt))}
              description={latest && `${formatTime(latest.takenAt)} 观测到的人数。${period ? ` 区间内观测到 ${formatExact(up)} 次关注（含取关后又关注）、${formatExact(down)} 次取关。` : ""}`}
            />;
          })}
          <OverviewMetric
            label="关注者净变化"
            value={intervalEnd && intervalStart && intervalEnd.follower.total - intervalStart.follower.total}
            signed
            note={period ?? "至少需要两份快照"}
            description="所选范围涉及的最后一份快照的关注者人数，减去第一个区间开始时那份快照的关注者人数。"
          />
          <OverviewMetric label="快照" value={chartSnapshots.length} note={latest && `最近 ${formatDate(latest.takenAt)}`}
            description="所选日期范围内包含的快照份数。" />
        </dl>
      </section>

      {/* 宽屏时最近变化和快照历史在右栏（src/web/aside.tsx），右栏收起时才放在这里。 */}
      <div className="x-narrow-only">
        <Section
          title="最近变化"
          aside={
            <Link href={`/users/${account.id}/changes`} className="x-more-link">
              全部变化
            </Link>
          }
        >
          {recent.length > 0 ? <ChangeList rows={recent} accountId={account.id} /> : <Empty>目前没有关注或取关记录。</Empty>}
        </Section>
        <Section title="快照历史">
          <SnapshotTimeline snapshots={snapshots} />
        </Section>
      </div>
    </>
  );
}

function ChartSelect<T extends string>({ label, variant, placeholder, value, options, onChange }: {
  label: string;
  variant: "metric" | "secondary" | "style";
  placeholder?: string;
  value: T;
  options: readonly { value: T; label: string; icon?: IconType }[];
  onChange: (value: T) => void;
}) {
  return (
    <Select.Root<T> items={options} value={value} onValueChange={(next) => next !== null && onChange(next)} modal={false}>
      <Select.Trigger
        aria-label={label}
        className={`x-overview-select x-overview-select-${variant}`}
        data-empty={value === "" || undefined}
      >
        <Select.Value>{value === "" ? placeholder : undefined}</Select.Value>
        <Select.Icon><FiChevronDown aria-hidden /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="x-overview-select-positioner" align="start" sideOffset={6} alignItemWithTrigger={false}>
          <Select.Popup className="x-overview-select-popup" aria-label={label}>
            <Select.List className="x-overview-select-list">
              {options.map(({ value: option, label: text, icon: Icon }) => (
                <Select.Item key={option} value={option} className="x-overview-select-item">
                  {Icon && <Icon aria-hidden />}
                  <Select.ItemText>{text}</Select.ItemText>
                  <Select.ItemIndicator className="x-overview-select-indicator"><FiCheck aria-hidden /></Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

/** 卡片上的数字缩写，点开的说明里写全。value 为空时写“—”。 */
function OverviewMetric({ label, value, signed, change, note, description }: {
  label: string; value: number | undefined; signed?: boolean; change?: ReactNode; note?: ReactNode; description?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const text = (format: (n: number) => string) => (value === undefined ? "—" : signed ? formatSigned(value, format) : format(value));
  return (
    <div className="x-overview-metric">
      <dt><button className="x-overview-metric-trigger" type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>{label}</button></dt>
      <dd>
        <div className="x-overview-metric-value">
          <strong>{text(formatCount)}</strong>
          {change}
        </div>
        {note && <span className="x-overview-metric-note">{note}</span>}
      </dd>
      <dialog ref={dialog} className="x-overview-dialog" aria-label={label}>
        <div className="x-overview-dialog-head">
          <h3>{label}</h3>
          <form method="dialog"><button className="x-icon-button" aria-label="关闭"><FiX /></button></form>
        </div>
        <p className="x-overview-metric-note">{description ?? "此范围内没有快照。"}</p>
        <div className="x-overview-metric-value"><strong>{text(formatExact)}</strong></div>
      </dialog>
    </div>
  );
}
