import { Select } from "@base-ui/react/select";
import { useRef, useState, type ReactNode } from "react";
import type { IconType } from "react-icons";
import { FiBarChart2, FiCalendar, FiCheck, FiChevronDown, FiDownload, FiExternalLink, FiTrendingUp, FiX } from "react-icons/fi";
import { Link } from "wouter";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { recentChanges } from "../changes";
import { ChangeBars, ChangeLegend, TrendChart, type TrendStyle } from "../charts";
import { ChangeList, Deltas, Empty, ErrorBox, FilterPills, Header, type HeaderTab, KIND_LABEL, Loading, Section } from "../components";
import { formatCount, formatDate, formatSigned, formatTime, formatWindow } from "../format";
import { downloadSnapshots, presetRange, snapshotDay, type DateRange } from "../overviewData";

const KINDS = ["follower", "following"] as const;
const METRICS = KINDS.map((value) => ({ value, label: `${KIND_LABEL[value]} 人数` }));
const CHART_STYLES = [
  { value: "bar", label: "柱状图", icon: FiBarChart2 },
  { value: "line", label: "折线图", icon: FiTrendingUp },
] as const;
const RANGES = [
  { value: "7", label: "7 天" },
  { value: "14", label: "2 周" },
  { value: "28", label: "4 周" },
  { value: "90", label: "90 天" },
  { value: "365", label: "1 年" },
  { value: "all", label: "全部" },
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

/** 账号下各页共用的标题栏：概览页标题是账号名，其他页是页面名；下面一行是 @handle 和最近快照时间。 */
export function AccountHeader({ account, section, back, tabs }: { account: AccountSummary; section?: string; back?: string; tabs?: HeaderTab[] }) {
  return (
    <Header
      title={section ?? (account.displayName || account.username)}
      subtitle={
        <>
          @{account.username}
          {account.lastTakenAt && ` · 最近快照 ${formatTime(account.lastTakenAt)}`}
        </>
      }
      back={back}
      tabs={tabs}
      tabsLabel="列表"
      actions={
        <a className="x-outline-button" href={`https://x.com/${account.username}`} target="_blank" rel="noreferrer" title="在 X 上打开">
          <span>在 X 上打开</span>
          <FiExternalLink />
        </a>
      }
    />
  );
}

function Overview({ account, snapshots }: { account: AccountSummary; snapshots: SnapshotChanges[] }) {
  const [kind, setKind] = useState<RelationKind>("follower");
  const [compare, setCompare] = useState(false);
  const [chartStyle, setChartStyle] = useState<TrendStyle>("bar");
  const [range, setRange] = useState<RangeChoice>("all");
  const [custom, setCustom] = useState<DateRange>();
  const [dateError, setDateError] = useState("");
  const dateDialog = useRef<HTMLDialogElement>(null);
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
  const intervals = chartSnapshots.slice(0, -1);
  const period = latest && oldest && intervals.length > 0 ? formatWindow(oldest.takenAt, latest.takenAt) : null;
  const recent = recentChanges(snapshots);
  const secondary = kind === "follower" ? "following" : "follower";

  return (
    <>
      <section className="x-overview" aria-labelledby="account-overview-heading">
        <div className="x-overview-toolbar">
          <h2 id="account-overview-heading">账号概览</h2>
          <div className="x-overview-range-controls">
            <button
              className={range === "custom" ? "x-pill x-overview-tool is-active" : "x-pill x-overview-tool"}
              type="button"
              aria-label="选择日期范围"
              aria-haspopup="dialog"
              aria-pressed={range === "custom"}
              title={dates ? `${dates.from} – ${dates.to}` : "选择日期范围"}
              disabled={!bounds}
              onClick={() => {
                setDateError("");
                dateDialog.current?.querySelector("form")?.reset();
                dateDialog.current?.showModal();
              }}
            >
              <FiCalendar aria-hidden />
            </button>
            <FilterPills label="图表范围（截至最新快照）" hideLabel value={range} options={RANGES} onChange={setRange} />
            <button
              className="x-pill x-overview-tool"
              type="button"
              title="下载 CSV"
              aria-label="下载 CSV"
              disabled={!oldest}
              onClick={() => oldest && downloadSnapshots(account.id, oldest, intervals)}
            >
              <FiDownload aria-hidden />
            </button>
          </div>
        </div>
        {range === "custom" && dates && <p className="x-overview-selected-range">{dates.from} – {dates.to}</p>}

        <dialog ref={dateDialog} className="x-overview-dialog" aria-labelledby="x-overview-date-title">
          <div className="x-overview-dialog-head">
            <h3 id="x-overview-date-title">日期范围</h3>
            <button type="button" className="x-icon-button" aria-label="关闭" onClick={() => dateDialog.current?.close()}><FiX /></button>
          </div>
          <form onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const from = String(fields.get("from"));
            const to = String(fields.get("to"));
            if (from > to) {
              setDateError("结束日期不能早于开始日期。");
              return;
            }
            setCustom({ from, to });
            setRange("custom");
            dateDialog.current?.close();
          }}>
            <label>开始日期
              <input name="from" type="date" required min={bounds?.from} max={bounds?.to}
                defaultValue={dates && bounds && dates.from > bounds.from ? dates.from : bounds?.from} />
            </label>
            <label>结束日期
              <input name="to" type="date" required min={bounds?.from} max={bounds?.to} defaultValue={dates?.to ?? bounds?.to} />
            </label>
            {dateError && <p role="alert">{dateError}</p>}
            <button className="x-solid-button" type="submit">应用</button>
          </form>
        </dialog>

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
            <TrendChart snapshots={chartSnapshots} kind={kind} secondary={compare ? secondary : undefined} style={chartStyle} />
          </div>
        </div>

        <div className="x-overview-changes">
          {KINDS.map((relation) => (
            <section key={relation} className="x-overview-chart">
              <div className="x-overview-chart-head">
                <h3>{KIND_LABEL[relation]} 增减</h3>
                <ChangeLegend />
              </div>
              <div className="x-overview-plot">
                <ChangeBars intervals={intervals} kind={relation} />
              </div>
            </section>
          ))}
        </div>

        <dl className="x-overview-metrics" aria-label="账号指标">
          {KINDS.map((relation) => {
            const value = latest ? formatCount(latest[relation].total) : "—";
            const up = intervals.reduce((sum, snapshot) => sum + snapshot[relation].followed.length, 0);
            const down = intervals.reduce((sum, snapshot) => sum + snapshot[relation].unfollowed.length, 0);
            return <OverviewMetric key={relation} label={KIND_LABEL[relation]} value={value}
              change={period && <Deltas up={up} down={down} />}
              note={period ?? (latest && formatDate(latest.takenAt))}
              description={latest && `${formatTime(latest.takenAt)} 观测到的人数。${period ? ` 区间内观测到 ${formatCount(up)} 次新关注、${formatCount(down)} 次取关。` : ""}`}
            />;
          })}
          <OverviewMetric
            label="Follower 净变化"
            value={latest && oldest && period ? formatSigned(latest.follower.total - oldest.follower.total) : "—"}
            note={period ?? "至少需要两份快照"}
            description="所选范围内最后一份快照的 Follower 人数，减去第一份快照的 Follower 人数。"
          />
          <OverviewMetric label="快照" value={formatCount(chartSnapshots.length)} note={latest && `最近 ${formatDate(latest.takenAt)}`}
            description="所选日期范围内包含的快照份数。" />
        </dl>
      </section>

      {/* 宽屏时最近变化和快照历史在右栏（src/web/aside.tsx），右栏收起时才放在这里。 */}
      <div className="x-narrow-only">
        <Section
          title="最近变化"
          aside={
            <Link href={`/accounts/${account.id}/changes`} className="x-more-link">
              全部变化
            </Link>
          }
        >
          {recent.length > 0 ? <ChangeList rows={recent} accountId={account.id} /> : <Empty>目前没有关注或取关记录。</Empty>}
        </Section>
        <Section title="快照历史">
          <SnapshotList snapshots={snapshots} />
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

function OverviewMetric({ label, value, change, note, description }: {
  label: string; value: string; change?: ReactNode; note?: ReactNode; description?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <div className="x-overview-metric">
      <dt><button className="x-overview-metric-trigger" type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>{label}</button></dt>
      <dd>
        <div className="x-overview-metric-value">
          <strong>{value}</strong>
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
        <div className="x-overview-metric-value"><strong>{value}</strong></div>
      </dialog>
    </div>
  );
}

function SnapshotList({ snapshots }: { snapshots: SnapshotChanges[] }) {
  return (
    <div className="x-list">
      <div className="x-list-head x-cols-snapshots">
        <span>快照时间</span>
        <span className="right">Follower</span>
        <span className="right">变化</span>
        <span className="right">Following</span>
        <span className="right">变化</span>
      </div>
      {snapshots.map((s) => (
        <div key={s.snapshotId} className="x-list-row x-cols-snapshots">
          <span className="num">{formatTime(s.takenAt)}</span>
          <span className="num right">{formatCount(s.follower.total)}</span>
          <span className="right">{s.baseline ? <span className="muted">基线</span> : <Deltas up={s.follower.followed.length} down={s.follower.unfollowed.length} />}</span>
          <span className="num right">{formatCount(s.following.total)}</span>
          <span className="right">{s.baseline ? <span className="muted">基线</span> : <Deltas up={s.following.followed.length} down={s.following.unfollowed.length} />}</span>
        </div>
      ))}
    </div>
  );
}
