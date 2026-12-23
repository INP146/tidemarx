import type { ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  Rectangle,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
  type BarShapeProps,
  useXAxisScale,
} from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";
import type { SnapshotChanges } from "../shared/api";
import type { RelationKind } from "../shared/snapshot";
import { KIND_LABEL } from "./components";
import { formatAxis, formatExact, formatMonthDay, formatMonthDayTime, formatTime } from "./format";
import type { Segment, SegmentUnit } from "./segments";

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

/** 横轴刻度：按小时分段时带上时刻，不然同一天的几根柱子都写成同一个日期。 */
const tickFormat = (unit: SegmentUnit) => (unit === "hour" ? formatMonthDayTime : formatMonthDay);

/** 柱子从 0 开始。折线按真实时间间隔排列，纵轴收紧以便看出小幅变化。 */
export function TrendChart({ unit, snapshots, kind, secondary, style }: {
  unit: SegmentUnit; snapshots: readonly SnapshotChanges[]; kind: RelationKind; secondary?: RelationKind; style: TrendStyle;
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
          tickFormatter={tickFormat(unit)}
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
                  value={formatExact(Number(entry.value))} name={KIND_LABEL[relation]} />;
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

/**
 * 每段的新关注（向上）和取关（向下），段见 segments.ts。横轴是真实时间，柱子从段的开始画到结束，
 * 宽度和时长成正比：只有归档时 7 天一根宽柱，频繁采集时一天一根窄柱，一眼看得出每根覆盖多久，
 * 不折算成“每天平均”。向上的柱子含取关后又关注的人（他们也是这段里多出来的），提示里单独给出其中几个。
 */
export function ChangeBars({ unit, segments, kind, range }: {
  unit: SegmentUnit; segments: readonly Segment[]; kind: RelationKind; range: Range;
}) {
  const data = segments.map((s) => {
    const from = Date.parse(s.from);
    const to = Date.parse(s.to);
    return {
      t: (from + to) / 2,
      from,
      to,
      intervals: s.intervals,
      followed: s[kind].followed + s[kind].refollowed,
      unfollowed: -s[kind].unfollowed,
      refollowed: s[kind].refollowed,
    };
  });
  if (data.length === 0) return <div className="chart-empty">此范围需要两份快照才能显示增减</div>;
  type Datum = (typeof data)[number];

  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} stackOffset="sign" margin={margin}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis
          {...xAxisStyle}
          dataKey="t"
          type="number"
          scale="time"
          domain={[data[0]!.from, data.at(-1)!.to]}
          // 刻度放在段的边界（都是快照的时刻），不放在中点：中点那个时刻没有快照。
          ticks={[...data.map((d) => d.from), data.at(-1)!.to]}
          tickFormatter={tickFormat(unit)}
          minTickGap={16}
        />
        <YAxis
          {...yAxisStyle}
          tickFormatter={formatAxis}
          tickCount={4}
          domain={([min, max]) => min === 0 && max === 0 ? [0, 1] : [Math.min(min, 0), Math.max(max, 0)]}
        />
        <ReferenceLine y={0} stroke={GRID} />
        <Tooltip
          cursor={false}
          content={(p: TipProps) => {
            const d = p.payload?.[0]?.payload as Datum | undefined;
            return (
              <ChartTooltip active={p.active && !!d} title={d ? `${formatTime(d.from)} – ${formatTime(d.to)}` : ""}>
                {d && (
                  <>
                    <TooltipRow color={BLUE} value={`+${formatExact(d.followed)}`} name="新关注" />
                    {d.refollowed > 0 && <TooltipRow color={MUTED} value={formatExact(d.refollowed)} name="其中取关又关注" />}
                    <TooltipRow color={RED} value={`−${formatExact(-d.unfollowed)}`} name="取关" />
                    {d.intervals > 1 && <div className="tooltip-note">合并了 {formatExact(d.intervals)} 次快照之间的变化</div>}
                    {range && (d.from < range.from || d.to > range.to) && (
                      <div className="tooltip-note">这段有一部分在所选日子之外，变化发生在哪一刻不知道，整段算进来</div>
                    )}
                  </>
                )}
              </ChartTooltip>
            );
          }}
        />
        <Bar dataKey="followed" stackId="s" fill={BLUE} isAnimationActive={false} shape={(p: BarShapeProps) => <SpanBar {...p} up range={range} />} />
        <Bar dataKey="unfollowed" stackId="s" fill={RED} isAnimationActive={false} shape={(p: BarShapeProps) => <SpanBar {...p} range={range} />} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** 从段的开始画到结束的柱子；相邻两根之间留一点缝（窄柱留得少，最窄 1px）。 */
/** 所选日子对应的时间段（毫秒），没选日期范围（ALL）时为空。 */
type Range = { from: number; to: number } | undefined;

/**
 * 从段的开始画到结束的柱子；相邻两根之间留一点缝（窄柱留得少，最窄 1px）。
 * 区间不切开，所以和所选日子沾边的段可能伸出范围：伸出去的部分画淡，范围里的照常，圆角只留在柱子真正的两端。
 */
function SpanBar({ up, range, ...p }: BarShapeProps & { up?: boolean; range: Range }) {
  const scale = useXAxisScale();
  const d = p.payload as { from: number; to: number } | undefined;
  const x0 = d && scale ? scale(d.from) : undefined;
  const x1 = d && scale ? scale(d.to) : undefined;
  if (x0 === undefined || x1 === undefined || !p.height) return null;
  const span = x1 - x0;
  const gap = Math.min(2, span * 0.15);
  const left = x0 + gap;
  const right = left + Math.max(1, span - 2 * gap);
  // 圆角的顺序：左上、右上、右下、左下。
  const corners = (l: boolean, r: boolean): [number, number, number, number] =>
    up ? [l ? 2 : 0, r ? 2 : 0, 0, 0] : [0, 0, r ? 2 : 0, l ? 2 : 0];
  const r0 = range && scale ? scale(range.from) : undefined;
  const r1 = range && scale ? scale(range.to) : undefined;
  const inLeft = r0 === undefined ? left : Math.max(left, r0);
  const inRight = r1 === undefined ? right : Math.min(right, r1);
  const outside = inLeft > left || inRight < right;
  return (
    <>
      {outside && (
        <Rectangle x={left} y={p.y} width={right - left} height={p.height} fill={p.fill} fillOpacity={0.35} radius={corners(true, true)} />
      )}
      {inRight > inLeft && (
        <Rectangle
          x={inLeft}
          y={p.y}
          width={inRight - inLeft}
          height={p.height}
          fill={p.fill}
          radius={corners(inLeft === left, inRight === right)}
        />
      )}
    </>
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
