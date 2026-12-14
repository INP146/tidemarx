import { Link } from "wouter";
import type { UserEvent, UserHistory } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { ErrorBox, KIND_LABEL, Loading, PageHeader, Panel } from "../components";
import { formatWindow } from "../format";

const STATUS: Record<RelationKind, { yes: string; no: string }> = {
  follower: { yes: "正在关注你", no: "已取关你" },
  following: { yes: "你正在关注", no: "你已取关" },
};

/** 某个人和账号之间的全部关注、取关记录。现在只有 ID，资料以后补全。 */
export function UserPage({ accountId, userId }: { accountId: string; userId: string }) {
  const history = useApi<UserHistory>(`/accounts/${accountId}/users/${userId}`);
  return (
    <>
      <Link href={`/accounts/${accountId}`} className="back link">
        ← 返回概览
      </Link>
      <PageHeader
        title={<span className="mono">{userId}</span>}
        subtitle={
          <a className="link" href={`https://x.com/i/user/${userId}`} target="_blank" rel="noreferrer">
            在 X 上打开 ↗
          </a>
        }
      />
      {history.status === "loading" && <Loading />}
      {history.status === "error" && <ErrorBox message={history.message} />}
      {history.status === "ok" && (
        <div className="chart-row chart-row-even">
          {(["follower", "following"] as const).map((kind) => (
            <EventPanel key={kind} kind={kind} events={history.data[kind]} />
          ))}
        </div>
      )}
    </>
  );
}

function EventPanel({ kind, events }: { kind: RelationKind; events: UserEvent[] }) {
  const last = events.at(-1);
  const status = !last ? "记录里没有" : last.type === "follow" ? STATUS[kind].yes : STATUS[kind].no;
  return (
    <Panel
      flush
      title={KIND_LABEL[kind]}
      aside={<span className={last?.type === "follow" ? "badge badge-strong" : "badge"}>{status}</span>}
    >
      {events.length > 0 ? (
        <table className="table">
          <thead>
            <tr>
              <th>记录</th>
              <th className="right">发生在</th>
            </tr>
          </thead>
          <tbody>
            {[...events].reverse().map((e, i) => (
              <tr key={i}>
                <td>
                  <span className={e.type === "follow" ? "badge badge-followed" : "badge badge-unfollowed"}>
                    {e.type === "follow" ? "关注" : "取关"}
                  </span>
                </td>
                <td className="right muted nowrap">{formatWindow(e.notBefore, e.notAfter)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="state muted">这个人和账号之间没有 {KIND_LABEL[kind]} 记录。</div>
      )}
    </Panel>
  );
}
