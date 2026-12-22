import { useEffect, useState } from "react";
import { FiSearch, FiX } from "react-icons/fi";
import type { PeopleSearchPage } from "../../shared/api";
import { useApi, useStartTracking } from "../api";
import { Empty, ErrorBox, Loading, Pager, UserCell } from "../components";
import { formatCount } from "../format";
import { offsetParam, queryOffset, useQuery } from "../history";

const PAGE_SIZE = 50;
/** 停止输入多久后才搜。 */
const TYPING_MS = 250;

/** 搜索，现在只搜本地见过的人，不会去查 X。搜的内容和翻页在地址里（`?q=&offset=`），点进某人再返回时还在。 */
export function SearchPage() {
  const [query, setQuery] = useQuery();
  const q = query.get("q") ?? "";
  const [text, setText] = useState(q);
  // 地址自己变了（后退、再点一次导航）时，输入框跟着变。
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (text === q) return;
    const timer = setTimeout(() => setQuery({ q: text || undefined, offset: undefined }), TYPING_MS);
    return () => clearTimeout(timer);
  }, [text, q]);

  return (
    <>
      <header className="x-header">
        <div className="x-header-bar">
          <label className="x-search">
            <FiSearch aria-hidden />
            <input
              type="search"
              aria-label="搜索"
              placeholder="搜索 handle、名字、简介"
              autoFocus={!q}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={200}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {text && (
              <button type="button" aria-label="清空" onClick={() => setText("")}>
                <FiX aria-hidden />
              </button>
            )}
          </label>
        </div>
      </header>
      {q.trim() ? <People q={q} offset={queryOffset(query.get("offset"))} onPage={(v) => setQuery({ offset: offsetParam(v) })} /> : <Empty>搜索本地见过的人：追踪的账号，和它们的关注者、正在关注。</Empty>}
    </>
  );
}

function People({ q, offset, onPage }: { q: string; offset: number; onPage: (offset: number) => void }) {
  const page = useApi<PeopleSearchPage>(`/search/people?q=${encodeURIComponent(q)}&offset=${offset}&limit=${PAGE_SIZE}`);
  const startTracking = useStartTracking();
  if (page.status === "loading") return <Loading />;
  if (page.status === "error") return <ErrorBox message={page.message} />;
  if (page.data.total === 0) {
    return (
      <Empty>
        本地没有找到。还没有资料的人只能按完整的 ID 搜；要追踪没见过的公开账号，用
        <button type="button" className="x-link-button" onClick={startTracking}>
          追踪账号
        </button>
        。
      </Empty>
    );
  }
  return (
    <>
      <div className="x-filters">
        <span className="x-filter-count">共 {formatCount(page.data.total)} 人</span>
      </div>
      <div className="x-user-list">
        {page.data.items.map(({ userId, formerHandle }) => (
          <UserCell key={userId} userId={userId} meta={formerHandle && `曾用 @${formerHandle}`} />
        ))}
      </div>
      <Pager offset={offset} pageSize={PAGE_SIZE} total={page.data.total} onChange={onPage} />
    </>
  );
}
