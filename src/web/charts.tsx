import type { ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";
import type { SnapshotChanges } from "../shared/api";
import type { RelationKind } from "../shared/snapshot";
import { KIND_LABEL } from "./components";
import { formatAxis, formatCount, formatMonthDay, formatTime } from "./format";

// SVG 直接引用 styles.css 的主题变量。
const BLUE = "var(--analytics-blue)";
const GREEN = "var(--analytics-positive)";
const RED = "var(--danger)";
const CARD = "var(--analytics-card)";
const GRID = "var(--analytics-line)";
const MUTED = "var(--analytics-muted)";
const CURSOR = "var(--analytics-chart-cursor)";

type TipProps = TooltipContentProps<ValueType, NameType>;

const axisTick = { fill: MUTED, fontSize: 11 };
const margin = { top: 5, right: 10, bottom: 0, left: 0 };
const xAxisStyle = { tick: axisTick, tickLine: false, axisLine: false, tickMargin: 8, height: 35 };
const yAxisStyle = { tick: axisTick, tickLine: false, axisLine: false, tickMargin: 8, width: 49, allowDecimals: false };

export type TrendStyle = "bar" | "line";

/** 柱子从 0 开始。折线按真实时间间隔排列，纵轴收紧以便看出小幅变化。 */
export function TrendChart({ snapshots, kind, secondary, style }: {
  snapshots: readonly SnapshotChanges[]; kind: RelationKind; secondary?: RelationKind; style: TrendStyle;
}) {
  const data = snapshots.toReversed().map((s) => ({ t: Date.parse(s.takenAt), follower: s.follower.total, following: s.following.total }));
  if (data.length === 0) return <div className="chart-empty">此范围内没有快照</div>;
  const timeAxis = style === "line" && data.length > 1;
  const Chart = style === "bar" ? BarChart : LineChart;
  const series = secondary ? [kind, secondary] : [kind];
  const domain: [number | "auto", "auto"] = [style === "line" ? "auto" : 0, "auto"];

  return (
    <ResponsiveContainer width="100%" height="100%">
      <Chart data={data} margin={margin}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis
          {...xAxisStyle}
          dataKey="t"
          type={timeAxis ? "number" : "category"}
          scale={timeAxis ? "time" : "auto"}
          domain={["dataMin", "dataMax"]}
          ticks={timeAxis ? data.map((point) => point.t) : undefined}
          tickFormatter={formatMonthDay}
          minTickGap={24}
        />
        <YAxis {...yAxisStyle} yAxisId={kind} tickFormatter={formatAxis} domain={domain} />
        {secondary && (
          <YAxis {...yAxisStyle} yAxisId={secondary} orientation="right" tick={{ ...axisTick, fill: GREEN }} tickFormatter={formatAxis} domain={domain} />
        )}
        <Tooltip
          cursor={style === "line" ? { stroke: GRID } : { fill: CURSOR, stroke: "none" }}
          content={(p: TipProps) => (
            <ChartTooltip active={p.active} title={p.label != null ? formatTime(Number(p.label)) : ""}>
              {series.map((relation) => {
                const entry = p.payload?.find((item) => item.dataKey === relation);
                return entry && <TooltipRow key={relation} color={relation === kind ? BLUE : GREEN}
                  value={formatCount(Number(entry.value))} name={KIND_LABEL[relation]} />;
              })}
            </ChartTooltip>
          )}
        />
        {series.map((relation) => {
          const color = relation === kind ? BLUE : GREEN;
          return style === "bar" ? (
            <Bar key={relation} yAxisId={relation} dataKey={relation} fill={color} maxBarSize={64} radius={[2, 2, 0, 0]} isAnimationActive={false} />
          ) : (
            <Line key={relation} yAxisId={relation} type="linear" dataKey={relation} stroke={color} strokeWidth={2} isAnimationActive={false}
              dot={data.length === 1 ? { r: 4, fill: color, stroke: CARD } : false}
              activeDot={{ r: 4, fill: color, stroke: CARD, strokeWidth: 2 }} />
          );
        })}
      </Chart>
    </ResponsiveContainer>
  );
}

/** 每次快照的新关注（向上）和取关（向下）。取关后又关注净变化为 0，不画，只在提示里给出。 */
export function ChangeBars({ intervals, kind }: { intervals: readonly SnapshotChanges[]; kind: RelationKind }) {
  const data = intervals
    .toReversed()
    .map((s) => ({
      t: s.takenAt,
      from: s.previousTakenAt!,
      followed: s[kind].followed.length,
      unfollowed: -s[kind].unfollowed.length,
      refollowed: s[kind].refollowed.length,
    }));
  if (data.length === 0) return <div className="chart-empty">此范围需要两份快照才能显示增减</div>;

  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} stackOffset="sign" margin={margin}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis {...xAxisStyle} dataKey="t" tickFormatter={formatMonthDay} minTickGap={16} />
        <YAxis
          {...yAxisStyle}
          tickFormatter={formatAxis}
          tickCount={4}
          domain={([min, max]) => min === 0 && max === 0 ? [0, 1] : [Math.min(min, 0), Math.max(max, 0)]}
        />
        <ReferenceLine y={0} stroke={GRID} />
        <Tooltip
          cursor={{ fill: CURSOR, stroke: "none" }}
          content={(p: TipProps) => {
            const d = p.payload?.[0]?.payload as (typeof data)[number] | undefined;
            return (
              <ChartTooltip active={p.active && !!d} title={d ? `${formatTime(d.from)} – ${formatTime(d.t)}` : ""}>
                {d && (
                  <>
                    <TooltipRow color={BLUE} value={`+${formatCount(d.followed)}`} name="新关注" />
                    <TooltipRow color={RED} value={`−${formatCount(-d.unfollowed)}`} name="取关" />
                    {d.refollowed > 0 && <TooltipRow color={MUTED} value={formatCount(d.refollowed)} name="取关又关注" />}
                  </>
                )}
              </ChartTooltip>
            );
          }}
        />
        <Bar dataKey="followed" stackId="s" fill={BLUE} maxBarSize={28} radius={[2, 2, 0, 0]} isAnimationActive={false} />
        <Bar dataKey="unfollowed" stackId="s" fill={RED} maxBarSize={28} radius={[0, 0, 2, 2]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** 增减柱的图例，放在区块标题右边。 */
export function ChangeLegend() {
  return (
    <span className="legend">
      <span>
        <i className="key" style={{ background: BLUE }} />
        新关注
      </span>
      <span>
        <i className="key" style={{ background: RED }} />
        取关
      </span>
    </span>
  );
}

function ChartTooltip({ active, title, children }: { active?: boolean; title: string; children: ReactNode }) {
  if (!active) return null;
  return (
    <div className="chart-tooltip">
      <div>{title}</div>
      {children}
    </div>
  );
}

function TooltipRow({ color, value, name }: { color: string; value: string; name: string }) {
  return (
    <div className="tooltip-row">
      <i className="tooltip-key" aria-hidden style={{ background: color }} />
      <span className="tooltip-label">{name}</span>
      <strong>{value}</strong>
    </div>
  );
}
