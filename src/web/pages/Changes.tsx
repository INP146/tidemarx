import { useMemo, useState } from "react";
import type { AccountSummary, SnapshotChanges } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { type ChangeType, changeRows } from "../changes";
import { ChangeTable, Empty, ErrorBox, Loading, Pager, Panel, Segmented } from "../components";
import { formatCount } from "../format";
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

/** 全部变化的明细，可以按关系、按类型筛选。 */
export function ChangesPage({ account }: { account: AccountSummary }) {
  const snapshots = useApi<SnapshotChanges[]>(`/accounts/${account.id}/snapshots`);
  const [kind, setKind] = useState<RelationKind | "all">("all");
  const [type, setType] = useState<ChangeType | "all">("all");
  const [offset, setOffset] = useState(0);

  const all = useMemo(() => (snapshots.status === "ok" ? changeRows(snapshots.data) : []), [snapshots]);
  const rows = all.filter((r) => (kind === "all" || r.kind === kind) && (type === "all" || r.type === type));
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setOffset(0);
  };

  return (
    <>
      <AccountHeader account={account} section="变化" />
      <div className="filters">
        <Segmented label="关系" value={kind} options={KIND_OPTIONS} onChange={filter(setKind)} />
        <Segmented label="类型" value={type} options={TYPE_OPTIONS} onChange={filter(setType)} />
        <span className="muted">{snapshots.status === "ok" && `${formatCount(rows.length)} 条`}</span>
      </div>
      {snapshots.status === "loading" && <Loading />}
      {snapshots.status === "error" && <ErrorBox message={snapshots.message} />}
      {snapshots.status === "ok" && (
        <Panel flush>
          {rows.length > 0 ? (
            <>
              <ChangeTable rows={rows.slice(offset, offset + PAGE_SIZE)} accountId={account.id} />
              <Pager offset={offset} pageSize={PAGE_SIZE} total={rows.length} onChange={setOffset} />
            </>
          ) : (
            <Empty>{all.length === 0 ? "只有基线，导入下一份归档后这里会列出变化。" : "没有符合条件的变化。"}</Empty>
          )}
        </Panel>
      )}
    </>
  );
}
