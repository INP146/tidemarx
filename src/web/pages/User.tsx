import { FiExternalLink, FiUser } from "react-icons/fi";
import type { UserEvent, UserHistory } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { ChangeStatus, Empty, ErrorBox, Header, KIND_LABEL, Loading, Section, xUserUrl } from "../components";
import { formatWindow } from "../format";

const STATUS: Record<RelationKind, { yes: string; no: string }> = {
  follower: { yes: "正在关注你", no: "已取关你" },
  following: { yes: "你正在关注", no: "你已取关" },
};

/** 某个人和账号之间的全部关注、取关记录。现在只有 ID，资料以后补全。 */
export function UserPage({ accountId, userId }: { accountId: string; userId: string }) {
  const history = useApi<UserHistory>(`/accounts/${accountId}/users/${userId}`);
  const data = history.status === "ok" ? history.data : null;

  return (
    <>
      <Header title="用户" subtitle={userId} back={`/accounts/${accountId}`} />
      <div className="x-lead">
        <span className="x-lead-icon">
          <FiUser />
        </span>
        <div>
          <h2>{userId}</h2>
          {data && (
            <div className="x-lead-badges">
              {(["follower", "following"] as const).map((kind) => {
                const last = data[kind].at(-1);
                if (!last) return null;
                const on = last.type === "follow";
                return (
                  <span key={kind} className={on ? "x-badge is-on" : "x-badge"}>
                    {on ? STATUS[kind].yes : STATUS[kind].no}
                  </span>
                );
              })}
            </div>
          )}
        </div>
        <a className="x-outline-button" href={xUserUrl(userId)} target="_blank" rel="noreferrer">
          在 X 上打开 <FiExternalLink />
        </a>
      </div>
      {history.status === "loading" && <Loading />}
      {history.status === "error" && <ErrorBox message={history.message} />}
      {data && (
        <div className="x-split">
          {(["follower", "following"] as const).map((kind) => (
            <EventSection key={kind} kind={kind} events={data[kind]} />
          ))}
        </div>
      )}
    </>
  );
}

function EventSection({ kind, events }: { kind: RelationKind; events: UserEvent[] }) {
  return (
    <Section title={`${KIND_LABEL[kind]} 记录`}>
      {events.length > 0 ? (
        <div className="x-list">
          <div className="x-list-head x-cols-events">
            <span>记录</span>
            <span className="right">发生在</span>
          </div>
          {[...events].reverse().map((e, i) => (
            <div key={i} className="x-list-row x-cols-events">
              <ChangeStatus type={e.type === "follow" ? "followed" : "unfollowed"} />
              <span className="x-time right">{formatWindow(e.notBefore, e.notAfter)}</span>
            </div>
          ))}
        </div>
      ) : (
        <Empty>没有 {KIND_LABEL[kind]} 记录。</Empty>
      )}
    </Section>
  );
}
