import { useMemo } from "react";
import { FiX } from "react-icons/fi";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { type ChangeType, changeRows, gained } from "../changes";
import {
  ChangeList,
  Deltas,
  Empty,
  ErrorBox,
  FilterMenu,
  type FilterOption,
  KIND_LABEL,
  Loading,
  Pager,
  querySort,
  SORT_OPTIONS,
  SortMenu,
  sortParam,
} from "../components";
import { DateRangePicker } from "../dateRangePicker";
import { formatCount, formatDate, formatTime, formatWindow } from "../format";
import { offsetParam, parseSet, queryOffset, setParam, useQuery } from "../history";
import { type DateRange, intervalsBetween, intervalsInRange, snapshotDay } from "../overviewData";
import { type SnapshotPair, SnapshotRangePicker } from "../snapshotRangePicker";
import { AccountHeader } from "./Overview";

const PAGE_SIZE = 100;

const KIND_OPTIONS: readonly { value: RelationKind; label: string }[] = [
  { value: "follower", label: "关注者" },
  { value: "following", label: "正在关注" },
];
const TYPE_OPTIONS: readonly { value: ChangeType; label: string }[] = [
  { value: "followed", label: "新关注" },
  { value: "unfollowed", label: "取关" },
  { value: "refollowed", label: "取关又关注" },
];
const KINDS = KIND_OPTIONS.map((o) => o.value);
const TYPES = TYPE_OPTIONS.map((o) => o.value);

const TOOL_BUTTON = "x-icon-button x-filter-button";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^\d+$/;

/** 地址里的日期范围（`?from=&to=`，本地日历日）：格式不对或开始晚于结束时当作没选。 */
function queryDates(query: URLSearchParams): DateRange | undefined {
  const from = query.get("from");
  const to = query.get("to");
  return from && to && DAY.test(from) && DAY.test(to) && from <= to ? { from, to } : undefined;
}

/** 地址里的两次快照（`?snap=<这次>&vs=<相对于>`，快照 ID）。 */
function queryPair(query: URLSearchParams): SnapshotPair | undefined {
  const to = query.get("snap");
  const from = query.get("vs");
  return to && from && ID.test(to) && ID.test(from) ? { from: Number(from), to: Number(to) } : undefined;
}

/**
 * 全部变化的明细，右上角的筛选菜单按关系（关注者、正在关注，可再限定互关）和类型勾选，每组至少留一项。
 * 旁边的排列方式按快照时间从新到旧（默认）或从旧到新；同一次快照里的先后不变。
 * 筛选、排列和翻页在地址里（`?kind=&mutual=1&type=&sort=oldest&offset=`），点进某人再返回时还在。
 * 范围二选一（选了一种就清掉另一种），同样在地址里：日期范围（`?from=&to=`）列出和这几天有重叠的区间里的变化，
 * 和概览的图表同一个算法（intervalsInRange）；两次快照（`?snap=&vs=`）列出这次快照相对于那次的变化，中间隔着别的快照时叠在一起。
 */
export function ChangesPage({ account }: { account: AccountSummary }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  const [query, setQuery] = useQuery();
  const kinds = parseSet(query.get("kind"), KINDS);
  const types = parseSet(query.get("type"), TYPES);
  const mutualOnly = query.get("mutual") === "1";
  const sort = querySort(query.get("sort"));
  const offset = queryOffset(query.get("offset"));
  const filtered = kinds.length < KINDS.length || types.length < TYPES.length || mutualOnly;
  const pair = queryPair(query);
  const dates = pair ? undefined : queryDates(query);
  const data = snapshots.status === "ok" ? snapshots.data : undefined;
  const oldest = data?.at(-1);
  const bounds = data?.[0] && oldest ? { from: snapshotDay(oldest.takenAt), to: snapshotDay(data[0].takenAt) } : undefined;

  /** 范围里的区间（结束快照，从新到旧）；没选范围时为空，表示全部。 */
  const intervals = useMemo(() => {
    if (!data) return undefined;
    if (pair) return intervalsBetween(data, pair.from, pair.to);
    if (dates) return intervalsInRange(data, dates);
    return undefined;
  }, [data, pair?.from, pair?.to, dates?.from, dates?.to]);

  const all = useMemo(() => {
    if (!data) return [];
    const rows = changeRows(intervals ?? data);
    // changeRows 从新到旧；倒过来时按快照整块倒，块里的顺序（关系、类型）不变。sort 是稳定的。
    return sort === "oldest" ? rows.toSorted((a, b) => (a.notAfter < b.notAfter ? -1 : a.notAfter > b.notAfter ? 1 : 0)) : rows;
  }, [data, intervals, sort]);
  const rows = all.filter((r) => kinds.includes(r.kind) && types.includes(r.type) && (!mutualOnly || r.mutual));
  // 换筛选时回到第一页。
  const toggle = <T extends string>(param: string, values: readonly T[], allowed: readonly T[], value: T, on: boolean) =>
    setQuery({ [param]: setParam(on ? [...values, value] : values.filter((v) => v !== value), allowed), offset: undefined });
  const setOffset = (v: number) => setQuery({ offset: offsetParam(v) });

  const groups = [
    {
      label: "关系",
      options: [
        ...KIND_OPTIONS.map(
          (o): FilterOption => ({
            id: o.value,
            label: o.label,
            checked: kinds.includes(o.value),
            disabled: kinds.length === 1 && kinds[0] === o.value,
            onChange: (on) => toggle("kind", kinds, KINDS, o.value, on),
          }),
        ),
        {
          id: "mutual",
          label: "互关",
          hint: "只看让双方成为或不再互关的变化",
          checked: mutualOnly,
          onChange: (on: boolean) => setQuery({ mutual: on ? "1" : undefined, offset: undefined }),
        },
      ],
    },
    {
      label: "类型",
      options: TYPE_OPTIONS.map(
        (o): FilterOption => ({
          id: o.value,
          label: o.label,
          checked: types.includes(o.value),
          disabled: types.length === 1 && types[0] === o.value,
          onChange: (on) => toggle("type", types, TYPES, o.value, on),
        }),
      ),
    },
  ];

  return (
    <>
      <AccountHeader account={account} section="变化" />
      <div className="x-filters">
        <span className="x-filter-count">{snapshots.status === "ok" && `${filtered ? "筛选后 " : "共 "}${formatCount(rows.length)} 条`}</span>
        <div className="x-filter-actions">
          {bounds ? (
            <DateRangePicker
              bounds={bounds}
              value={dates ?? bounds}
              active={dates !== undefined}
              triggerClassName={TOOL_BUTTON}
              onChange={(next) => setQuery({ from: next.from, to: next.to, snap: undefined, vs: undefined, offset: undefined })}
            />
          ) : null}
          {data && (
            <SnapshotRangePicker
              snapshots={data}
              value={pair}
              triggerClassName={TOOL_BUTTON}
              onChange={(next) => setQuery({ snap: String(next.to), vs: String(next.from), from: undefined, to: undefined, offset: undefined })}
            />
          )}
          <SortMenu options={SORT_OPTIONS} value={sort} onChange={(v) => setQuery({ sort: sortParam(v), offset: undefined })} />
          <FilterMenu
            groups={groups}
            active={filtered}
            onReset={() => setQuery({ kind: undefined, type: undefined, mutual: undefined, offset: undefined })}
          />
        </div>
      </div>
      {data && intervals && (
        <RangeSummary
          snapshots={data}
          intervals={intervals}
          label={
            pair
              ? `${formatSnapshot(data, pair.to)} 相对于 ${formatSnapshot(data, pair.from)}`
              : `${formatDate(`${dates!.from}T00:00`)} – ${formatDate(`${dates!.to}T00:00`)}`
          }
          onClear={() => setQuery({ from: undefined, to: undefined, snap: undefined, vs: undefined, offset: undefined })}
        />
      )}
      {snapshots.status === "loading" && <Loading />}
      {snapshots.status === "error" && <ErrorBox message={snapshots.message} />}
      {snapshots.status === "ok" &&
        (rows.length > 0 ? (
          <>
            <ChangeList rows={rows.slice(offset, offset + PAGE_SIZE)} accountId={account.id} />
            <Pager offset={offset} pageSize={PAGE_SIZE} total={rows.length} onChange={setOffset} />
          </>
        ) : (
          <Empty>
            {intervals
              ? all.length === 0
                ? "这段范围里没有变化。"
                : "没有符合条件的变化。"
              : all.length === 0
                ? "只有基线，导入下一份归档后这里会列出变化。"
                : "没有符合条件的变化。"}
          </Empty>
        ))}
    </>
  );
}

const formatSnapshot = (snapshots: readonly SnapshotChanges[], id: number) => {
  const s = snapshots.find((x) => x.snapshotId === id);
  return s ? formatTime(s.takenAt) : `快照 ${id}`;
};

/**
 * 选了范围时工具栏下面的一行：选的是什么、实际涉及的区间（日期范围按区间取并集，首尾可能伸出所选的日子），
 * 两种关系在这段里的增减（区间累加，和概览的指标卡同一口径），右边清除。
 */
function RangeSummary(props: { snapshots: readonly SnapshotChanges[]; intervals: readonly SnapshotChanges[]; label: string; onClear: () => void }) {
  const { intervals } = props;
  const end = intervals[0];
  const start = props.snapshots.find((s) => s.takenAt === intervals.at(-1)?.previousTakenAt);
  return (
    <div className="x-range-summary">
      <div className="x-range-summary-text">
        <strong>{props.label}</strong>
        <span>
          {end && start ? `${formatCount(intervals.length)} 个区间，${formatWindow(start.takenAt, end.takenAt)}` : "没有涉及任何区间"}
          {end &&
            (["follower", "following"] as const).map((kind) => (
              <span key={kind} className="x-range-summary-kind">
                {KIND_LABEL[kind]}{" "}
                <Deltas
                  up={intervals.reduce((n, s) => n + gained(s[kind]), 0)}
                  down={intervals.reduce((n, s) => n + s[kind].unfollowed.length, 0)}
                />
              </span>
            ))}
        </span>
      </div>
      <button type="button" className="x-icon-button x-filter-button" aria-label="清除范围" title="清除范围" onClick={props.onClear}>
        <FiX aria-hidden />
      </button>
    </div>
  );
}
