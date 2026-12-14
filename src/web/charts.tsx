import { type ReactNode, useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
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
import { formatAxis, formatCount, formatDate, formatMonthDay } from "./format";

// 图表规范：线 2px，柱子最宽 24px、数据端 4px 圆角、基线端是直角，网格是一像素实线，
// 文字只用文字颜色。颜色取自 styles.css 的 :root（已用色盲校验脚本验过亮暗两套）。

interface ChartColors {
  accent: string;
  danger: string;
  line: string;
  muted: string;
  panel: string;
  text: string;
}

function readColors(): ChartColors {
  const s = getComputedStyle(document.documentElement);
  const v = (name: string) => s.getPropertyValue(name).trim();
  return { accent: v("--accent"), danger: v("--danger"), line: v("--line"), muted: v("--muted"), panel: v("--panel"), text: v("--text") };
}

/** 读当前主题的颜色；系统切换亮暗时重新读。 */
function useChartColors(): ChartColors {
  const [colors, setColors] = useState(readColors);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setColors(readColors());
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return colors;
}

type TipProps = TooltipContentProps<ValueType, NameType>;

const HEIGHT = 200;
const axisTick = (c: ChartColors) => ({ fill: c.muted, fontSize: 12 });

/**
 * 某种关系的人数随快照的变化。单一序列，不要图例（卡片标题已经说明）。
 * 纵轴不从 0 开始（否则小幅变化看不出来），所以只画线、不填面积，免得面积被读成人数多少。
 */
export function TrendChart({ snapshots, kind }: { snapshots: readonly SnapshotChanges[]; kind: RelationKind }) {
  const c = useChartColors();
  const data = [...snapshots].reverse().map((s) => ({ t: Date.parse(s.takenAt), value: s[kind].total }));
  if (data.length < 2) return <div className="chart-empty muted">至少要有两份快照才能看出趋势</div>;
  const last = data.at(-1)!;

  return (
    <ResponsiveContainer width="100%" height={HEIGHT}>
      <AreaChart data={data} margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke={c.line} />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={["dataMin", "dataMax"]}
          tickFormatter={formatMonthDay}
          tick={axisTick(c)}
          tickLine={false}
          axisLine={{ stroke: c.line }}
          minTickGap={32}
        />
        <YAxis
          tickFormatter={formatAxis}
          tick={axisTick(c)}
          tickLine={false}
          axisLine={false}
          width={48}
          domain={["auto", "auto"]}
          allowDecimals={false}
        />
        <Tooltip
          cursor={{ stroke: c.muted, strokeWidth: 1 }}
          content={(p: TipProps) => (
            <ChartTooltip active={p.active} title={p.label != null ? formatDate(Number(p.label)) : ""}>
              {p.payload?.[0] && <TooltipRow color={c.accent} value={formatCount(Number(p.payload[0].value))} name="人数" />}
            </ChartTooltip>
          )}
        />
        <Area
          type="linear"
          dataKey="value"
          stroke={c.accent}
          strokeWidth={2}
          fill="none"
          isAnimationActive={false}
          dot={(p: { cx?: number; cy?: number; payload?: { t: number } }) =>
            p.payload?.t === last.t ? (
              <circle key="end" cx={p.cx} cy={p.cy} r={4} fill={c.accent} stroke={c.panel} strokeWidth={2} />
            ) : (
              <g key={p.payload?.t} />
            )
          }
          activeDot={{ r: 4, fill: c.accent, stroke: c.panel, strokeWidth: 2 }}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** 每次快照的新关注（向上）和取关（向下）。取关后又关注净变化为 0，不画，只在提示里给出。 */
export function ChangeBars({ snapshots, kind }: { snapshots: readonly SnapshotChanges[]; kind: RelationKind }) {
  const c = useChartColors();
  const data = [...snapshots]
    .reverse()
    .filter((s) => !s.baseline)
    .map((s) => ({
      t: s.takenAt,
      from: s.previousTakenAt!,
      followed: s[kind].followed.length,
      unfollowed: -s[kind].unfollowed.length,
      refollowed: s[kind].refollowed.length,
    }));
  if (data.length === 0) return <div className="chart-empty muted">导入第二份快照后显示每期的增减</div>;

  return (
    <>
      <ResponsiveContainer width="100%" height={HEIGHT - 24}>
        <BarChart data={data} stackOffset="sign" margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={c.line} />
          <XAxis dataKey="t" tickFormatter={formatMonthDay} tick={axisTick(c)} tickLine={false} axisLine={false} minTickGap={16} />
          <YAxis tickFormatter={formatAxis} tick={axisTick(c)} tickLine={false} axisLine={false} width={40} allowDecimals={false} />
          <ReferenceLine y={0} stroke={c.muted} />
          <Tooltip
            cursor={{ fill: c.line, fillOpacity: 0.5 }}
            content={(p: TipProps) => {
              const d = p.payload?.[0]?.payload as (typeof data)[number] | undefined;
              return (
                <ChartTooltip active={p.active && !!d} title={d ? `${formatDate(d.from)} – ${formatDate(d.t)}` : ""}>
                  {d && (
                    <>
                      <TooltipRow color={c.accent} value={`+${formatCount(d.followed)}`} name="新关注" />
                      <TooltipRow color={c.danger} value={`−${formatCount(-d.unfollowed)}`} name="取关" />
                      {d.refollowed > 0 && <TooltipRow color={c.muted} value={formatCount(d.refollowed)} name="取关又关注" />}
                    </>
                  )}
                </ChartTooltip>
              );
            }}
          />
          <Bar dataKey="followed" stackId="s" fill={c.accent} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="unfollowed" stackId="s" fill={c.danger} maxBarSize={24} radius={[0, 0, 4, 4]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
      <div className="legend">
        <span>
          <i className="key" style={{ background: c.accent }} />
          新关注
        </span>
        <span>
          <i className="key" style={{ background: c.danger }} />
          取关
        </span>
      </div>
    </>
  );
}

function ChartTooltip({ active, title, children }: { active?: boolean; title: string; children: ReactNode }) {
  if (!active) return null;
  return (
    <div className="chart-tooltip">
      <div className="muted">{title}</div>
      {children}
    </div>
  );
}

function TooltipRow({ color, value, name }: { color: string; value: string; name: string }) {
  return (
    <div className="tooltip-row">
      <i className="line-key" style={{ background: color }} />
      <strong>{value}</strong>
      <span className="muted">{name}</span>
    </div>
  );
}
