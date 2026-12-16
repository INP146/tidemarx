import { useMemo } from "react";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { type ChangeType, changeRows } from "../changes";
import { ChangeList, Empty, ErrorBox, FilterMenu, type FilterOption, Loading, Pager } from "../components";
import { formatCount } from "../format";
import { offsetParam, queryOffset, useQuery } from "../history";
import { AccountHeader } from "./Overview";

const PAGE_SIZE = 100;

const KIND_OPTIONS: readonly { value: RelationKind; label: string }[] = [
  { value: "follower", label: "Follower" },
  { value: "following", label: "Following" },
];
const TYPE_OPTIONS: readonly { value: ChangeType; label: string }[] = [
  { value: "followed", label: "新关注" },
  { value: "unfollowed", label: "取关" },
  { value: "refollowed", label: "取关又关注" },
];
const KINDS = KIND_OPTIONS.map((o) => o.value);
const TYPES = TYPE_OPTIONS.map((o) => o.value);

/** 地址里的多选（`a,b`）：只认得 allowed 里的，一个都没有时当作全选。 */
function parseSet<T extends string>(raw: string | null, allowed: readonly T[]): T[] {
  const picked = allowed.filter((a) => raw?.split(",").includes(a));
  return picked.length > 0 ? picked : [...allowed];
}
/** 写回地址：全选时去掉，其余按 allowed 的顺序用逗号连起来。 */
const setParam = <T extends string>(values: readonly T[], allowed: readonly T[]) =>
  values.length === allowed.length ? undefined : allowed.filter((a) => values.includes(a)).join(",");

/**
 * 全部变化的明细，右上角的筛选菜单按关系（Follower、Following，可再限定互关）和类型勾选，每组至少留一项。
 * 筛选和翻页在地址里（`?kind=&mutual=1&type=&offset=`），点进某人再返回时还在。
 */
export function ChangesPage({ account }: { account: AccountSummary }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  const [query, setQuery] = useQuery();
  const kinds = parseSet(query.get("kind"), KINDS);
  const types = parseSet(query.get("type"), TYPES);
  const mutualOnly = query.get("mutual") === "1";
  const offset = queryOffset(query.get("offset"));
  const filtered = kinds.length < KINDS.length || types.length < TYPES.length || mutualOnly;

  const all = useMemo(() => (snapshots.status === "ok" ? changeRows(snapshots.data) : []), [snapshots]);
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
        <FilterMenu
          groups={groups}
          active={filtered}
          onReset={() => setQuery({ kind: undefined, type: undefined, mutual: undefined, offset: undefined })}
        />
      </div>
      {snapshots.status === "loading" && <Loading />}
      {snapshots.status === "error" && <ErrorBox message={snapshots.message} />}
      {snapshots.status === "ok" &&
        (rows.length > 0 ? (
          <>
            <ChangeList rows={rows.slice(offset, offset + PAGE_SIZE)} accountId={account.id} />
            <Pager offset={offset} pageSize={PAGE_SIZE} total={rows.length} onChange={setOffset} />
          </>
        ) : (
          <Empty>{all.length === 0 ? "只有基线，导入下一份归档后这里会列出变化。" : "没有符合条件的变化。"}</Empty>
        ))}
    </>
  );
}
