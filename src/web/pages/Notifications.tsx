import { useContext } from "react";
import { Link } from "wouter";
import type { AccountSummary, FollowNotice, NoticePage } from "../../shared/api";
import { useApi } from "../api";
import { Empty, ErrorBox, Header, Loading, Pager } from "../components";
import { formatCount, formatWindow } from "../format";
import { offsetParam, queryOffset, useQuery } from "../history";
import { AccountAvatar } from "../profiles";
import { Accounts } from "../shell/accountsContext";

const PAGE_SIZE = 50;

/**
 * 最近发生了什么：全站有变化的快照从新到旧，一次一行，点进那个账号的变化页、只看这次快照。
 * 第一版，形态还没定（docs/modules.md「账号、搜索、统计、通知」）：没有已读未读。
 */
export function NotificationsPage() {
  const [query, setQuery] = useQuery();
  const offset = queryOffset(query.get("offset"));
  const page = useApi<NoticePage>(`/notifications?offset=${offset}&limit=${PAGE_SIZE}`);
  const accounts = useContext(Accounts);
  const byId = new Map(accounts.status === "ok" ? accounts.data.map((a) => [a.id, a]) : []);
  return (
    <>
      <Header title="通知" />
      {page.status === "loading" && <Loading />}
      {page.status === "error" && <ErrorBox message={page.message} />}
      {page.status === "ok" &&
        (page.data.total === 0 ? (
          <Empty>还没有变化。追踪的账号有人关注、取关时会出现在这里。</Empty>
        ) : (
          <>
            {page.data.items.map((n) => (
              <NoticeRow key={n.snapshotId} notice={n} account={byId.get(n.accountId)} />
            ))}
            <Pager offset={offset} pageSize={PAGE_SIZE} total={page.data.total} onChange={(v) => setQuery({ offset: offsetParam(v) })} />
          </>
        ))}
    </>
  );
}

function NoticeRow({ notice: n, account }: { notice: FollowNotice; account: AccountSummary | undefined }) {
  const parts = [
    n.follower.gained > 0 && `新增 ${formatCount(n.follower.gained)} 个关注者`,
    n.follower.lost > 0 && `${formatCount(n.follower.lost)} 人取关`,
    n.following.gained > 0 && `关注了 ${formatCount(n.following.gained)} 人`,
    n.following.lost > 0 && `取关了 ${formatCount(n.following.lost)} 人`,
  ].filter(Boolean);
  return (
    <Link className="x-event is-link" href={`/users/${n.accountId}/changes?snap=${n.snapshotId}&vs=${n.previousSnapshotId}`}>
      <AccountAvatar userId={n.accountId} name={account?.displayName || account?.username || ""} />
      <div>
        <p>
          <strong>{account ? `@${account.username}` : n.accountId}</strong> <span className="num">{parts.join("，")}</span>
        </p>
        <div className="x-user-cell-meta num">{formatWindow(n.previousTakenAt, n.takenAt)}</div>
      </div>
    </Link>
  );
}
