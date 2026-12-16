import { useMemo } from "react";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { type ChangeType, changeRows } from "../changes";
import { ChangeList, Empty, ErrorBox, FilterPills, Loading, Pager } from "../components";
import { formatCount } from "../format";
import { choiceParam, offsetParam, queryChoice, queryOffset, useQuery } from "../history";
import { AccountHeader } from "./Overview";

const PAGE_SIZE = 100;

const KIND_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "follower", label: "Follower" },
  { value: "following", label: "Following" },
] as const;
const TYPE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "followed", label: "新关注" },
  { value: "unfollowed", label: "取关" },
  { value: "refollowed", label: "取关又关注" },
] as const;

const KINDS = KIND_OPTIONS.map((o) => o.value);
const TYPES = TYPE_OPTIONS.map((o) => o.value);

/** 全部变化的明细，可以按关系、按类型筛选。筛选和翻页在地址里（`?kind=&type=&offset=`），点进某人再返回时还在。 */
export function ChangesPage({ account }: { account: AccountSummary }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  const [query, setQuery] = useQuery();
  const kind: RelationKind | "all" = queryChoice(query.get("kind"), KINDS);
  const type: ChangeType | "all" = queryChoice(query.get("type"), TYPES);
  const offset = queryOffset(query.get("offset"));

  const all = useMemo(() => (snapshots.status === "ok" ? changeRows(snapshots.data) : []), [snapshots]);
  const rows = all.filter((r) => (kind === "all" || r.kind === kind) && (type === "all" || r.type === type));
  // 换筛选时回到第一页。
  const setKind = (v: RelationKind | "all") => setQuery({ kind: choiceParam(v, KINDS), offset: undefined });
  const setType = (v: ChangeType | "all") => setQuery({ type: choiceParam(v, TYPES), offset: undefined });
  const setOffset = (v: number) => setQuery({ offset: offsetParam(v) });

  return (
    <>
      <AccountHeader account={account} section="变化" />
      <div className="x-filters">
        <FilterPills label="关系" value={kind} options={KIND_OPTIONS} onChange={setKind} />
        <FilterPills label="类型" value={type} options={TYPE_OPTIONS} onChange={setType} />
        {snapshots.status === "ok" && <span className="x-filter-count">{formatCount(rows.length)} 条</span>}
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
