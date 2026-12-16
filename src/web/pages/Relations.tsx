import type { AccountSummary, RelationList, RelationPage } from "../../shared/api";
import { useApi } from "../api";
import { Empty, ErrorBox, Header, Loading, Pager, Section, UserCell } from "../components";
import { formatCount, formatWindow } from "../format";
import { offsetParam, queryOffset, useQuery } from "../history";

const PAGE_SIZE = 100;

/** 列表页的三个 tab：地址里的一段、tab 上的字、空列表时的提示、每行的时间说明。 */
export const RELATION_LISTS: { list: RelationList; path: string; label: string; empty: string; when: string }[] = [
  { list: "follower", path: "followers", label: "关注者", empty: "现在没有人关注这个账号。", when: "关注发生在" },
  { list: "following", path: "following", label: "正在关注", empty: "这个账号现在没有关注任何人。", when: "关注发生在" },
  { list: "mutual", path: "mutual", label: "互关", empty: "现在没有互关的人。", when: "成为互关在" },
];

/** 当前的关注者、正在关注或互关列表（顶部 tab 切换），越靠前越晚关注，服务端分页；翻页在地址里（`?offset=`），点进某人再返回时还在。 */
export function RelationsPage({ account, list }: { account: AccountSummary; list: RelationList }) {
  const [query, setQuery] = useQuery();
  const offset = queryOffset(query.get("offset"));
  const setOffset = (v: number) => setQuery({ offset: offsetParam(v) });
  const page = useApi<RelationPage>(`/accounts/${account.id}/relations/${list}?offset=${offset}&limit=${PAGE_SIZE}`);
  const current = RELATION_LISTS.find((l) => l.list === list)!;
  const tabs = RELATION_LISTS.map((l) => ({ href: `/accounts/${account.id}/${l.path}`, label: l.label, active: l.list === list }));

  return (
    <>
      <Header tabs={tabs} tabsLabel="列表" />
      {page.status === "loading" && <Loading />}
      {page.status === "error" && <ErrorBox message={page.message} />}
      {page.status === "ok" &&
        (page.data.total === 0 ? (
          <Empty>{current.empty}</Empty>
        ) : (
          <Section title={`共 ${formatCount(page.data.total)} 人`} aside={list === "mutual" ? "越靠前越晚成为互关" : "越靠前越晚关注"}>
            <div className="x-user-list">
              {page.data.items.map((e) => (
                <UserCell key={e.userId} accountId={account.id} userId={e.userId} when={<span title={`${current.when} ${formatWindow(e.notBefore, e.notAfter)}`}>{formatWindow(e.notBefore, e.notAfter)}</span>} />
              ))}
            </div>
            <Pager offset={offset} pageSize={PAGE_SIZE} total={page.data.total} onChange={setOffset} />
          </Section>
        ))}
    </>
  );
}
