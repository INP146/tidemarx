import { Link } from "wouter";
import type { AccountSummary, RelationList, RelationPage, RelationState } from "../../shared/api";
import { useApi } from "../api";
import { Empty, ErrorBox, FilterMenu, type FilterOption, Header, Loading, Pager, personUrl, querySort, SORT_OPTIONS, SortMenu, sortParam, UserCell } from "../components";
import { formatCount, formatWindow } from "../format";
import { offsetParam, parseSet, queryOffset, setParam, useQuery } from "../history";
import { AccountName } from "../profiles";

const PAGE_SIZE = 100;

/** 列表页的四个 tab：地址里的一段、tab 上的字、空列表时的提示、每行的时间说明。 */
export const RELATION_LISTS: { list: RelationList; path: string; label: string; empty: string; when: string }[] = [
  { list: "follower", path: "followers", label: "关注者", empty: "现在没有人关注这个账号。", when: "关注发生在" },
  { list: "following", path: "following", label: "正在关注", empty: "这个账号现在没有关注任何人。", when: "关注发生在" },
  { list: "mutual", path: "mutual", label: "互关", empty: "现在没有互关的人。", when: "成为互关在" },
  { list: "seen", path: "seen", label: "出现过", empty: "还没有出现过任何人。", when: "第一次出现在" },
];

/** “出现过”的筛选项：四种关系状态，过去和现在两组共用。 */
const STATE_OPTIONS: readonly { value: RelationState; label: string }[] = [
  { value: "mutual", label: "互关" },
  { value: "follower", label: "只关注 Ta" },
  { value: "following", label: "只被 Ta 关注" },
  { value: "none", label: "互不关注" },
];
const STATES = STATE_OPTIONS.map((o) => o.value);

/**
 * 当前的关注者、正在关注、互关列表，或出现过的所有人（顶部 tab 切换），服务端分页。tab 下面的工具栏同变化页：左边人数，右边排列方式
 * （默认越靠前越晚关注，互关是越晚成为互关，出现过是越晚第一次出现；从旧到新整个倒过来）。
 * 出现过的人另有筛选菜单，按过去有过的（每次快照之后，含现在）和现在的关系状态勾选，每组至少留一项，由服务端筛。
 * 筛选、排列和翻页在地址里（`?past=&now=&sort=oldest&offset=`），点进某人再返回时还在。
 */
export function RelationsPage({ account, list }: { account: AccountSummary; list: RelationList }) {
  const [query, setQuery] = useQuery();
  const offset = queryOffset(query.get("offset"));
  const sort = querySort(query.get("sort"));
  const setOffset = (v: number) => setQuery({ offset: offsetParam(v) });
  const seen = list === "seen";
  const past = parseSet(query.get("past"), STATES);
  const now = parseSet(query.get("now"), STATES);
  const filtered = seen && (past.length < STATES.length || now.length < STATES.length);
  const filterParams = filtered
    ? [["past", setParam(past, STATES)], ["now", setParam(now, STATES)]].map(([k, v]) => (v ? `&${k}=${v}` : "")).join("")
    : "";
  const page = useApi<RelationPage>(`/accounts/${account.id}/relations/${list}?offset=${offset}&limit=${PAGE_SIZE}&sort=${sort}${filterParams}`);
  const stateGroup = (param: "past" | "now", label: string, values: RelationState[]) => ({
    label,
    options: STATE_OPTIONS.map(
      (o): FilterOption => ({
        id: `${param}-${o.value}`,
        label: o.label,
        checked: values.includes(o.value),
        disabled: values.length === 1 && values[0] === o.value,
        onChange: (on) => setQuery({ [param]: setParam(on ? [...values, o.value] : values.filter((v) => v !== o.value), STATES), offset: undefined }),
      }),
    ),
  });
  const current = RELATION_LISTS.find((l) => l.list === list)!;
  const tabs = RELATION_LISTS.map((l) => ({ id: l.path, href: `/users/${account.id}/${l.path}`, label: l.label, active: l.list === list }));

  return (
    <>
      <Header
        title={<AccountName userId={account.id} name={account.displayName || account.username} />}
        subtitle={<Link href={personUrl(account.id)}>@{account.username}</Link>}
        back={personUrl(account.id)}
        tabs={tabs}
        tabsLabel="列表"
      />
      <div className="x-filters">
        <span className="x-filter-count">{page.status === "ok" && `${filtered ? "筛选后 " : "共 "}${formatCount(page.data.total)} 人`}</span>
        <div className="x-filter-actions">
          <SortMenu options={SORT_OPTIONS} value={sort} onChange={(v) => setQuery({ sort: sortParam(v), offset: undefined })} />
          {seen && (
            <FilterMenu
              groups={[stateGroup("past", "过去（有过）", past), stateGroup("now", "现在", now)]}
              active={filtered}
              onReset={() => setQuery({ past: undefined, now: undefined, offset: undefined })}
            />
          )}
        </div>
      </div>
      {page.status === "loading" && <Loading />}
      {page.status === "error" && <ErrorBox message={page.message} />}
      {page.status === "ok" &&
        (page.data.total === 0 ? (
          <Empty>{filtered ? "没有符合条件的人。" : current.empty}</Empty>
        ) : (
          <>
            <div className="x-user-list">
              {page.data.items.map((e) => (
                <UserCell key={e.userId} accountId={account.id} userId={e.userId} when={<span title={`${current.when} ${formatWindow(e.notBefore, e.notAfter)}`}>{formatWindow(e.notBefore, e.notAfter)}</span>} />
              ))}
            </div>
            <Pager offset={offset} pageSize={PAGE_SIZE} total={page.data.total} onChange={setOffset} />
          </>
        ))}
    </>
  );
}
