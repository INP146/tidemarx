import { useEffect, useState } from "react";
import { FiSearch, FiX } from "react-icons/fi";
import { Link } from "wouter";
import type { PeopleSearchPage } from "../../shared/api";
import { useApi, useStartTracking } from "../api";
import { Empty, ErrorBox, Loading, Pager, UserCell } from "../components";
import { formatCount } from "../format";
import { offsetParam, queryChoice, queryOffset, useQuery } from "../history";
import { Feed } from "../posts";

const PAGE_SIZE = 50;
/** 停止输入多久后才搜。 */
const TYPING_MS = 250;

const TABS = ["people", "posts"] as const;
const TAB_LABEL = { people: "用户", posts: "帖子" };

/** 搜索本地见过的人和存下的帖子，不会去查 X。搜的内容、标签和翻页在地址里（`?q=&tab=&offset=`），点进去再返回时还在。没存帖子时没有标签，只搜人。 */
export function SearchPage({ hasPosts }: { hasPosts: boolean }) {
  const [query, setQuery] = useQuery();
  const q = query.get("q") ?? "";
  const tab = hasPosts ? queryChoice(query.get("tab"), TABS) : "people";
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
              placeholder={tab === "posts" ? "搜索存下的帖子" : "搜索 handle、名字、简介"}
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
        {hasPosts && (
          <nav className="x-tabs" aria-label="搜什么">
            {TABS.map((t) => (
              <Link key={t} href={searchUrl(q, t)} className={t === tab ? "is-active" : undefined} aria-current={t === tab ? "page" : undefined} replace>
                <span>{TAB_LABEL[t]}</span>
              </Link>
            ))}
          </nav>
        )}
      </header>
      {tab === "posts" ? (
        <Posts q={q.trim()} />
      ) : q.trim() ? (
        <People q={q} offset={queryOffset(query.get("offset"))} onPage={(v) => setQuery({ offset: offsetParam(v) })} />
      ) : (
        <Empty>搜索本地见过的人：追踪的账号，和它们的关注者、正在关注。</Empty>
      )}
    </>
  );
}

function searchUrl(q: string, tab: (typeof TABS)[number]): string {
  const params = new URLSearchParams({ ...(q && { q }), ...(tab !== TABS[0] && { tab }) }).toString();
  return params ? `/search?${params}` : "/search";
}

function Posts({ q }: { q: string }) {
  if (!q) {
    return (
      <Empty>
        搜索存下的帖子：正文、链接和图片说明。几个词用空格隔开，都有的才列出来；加引号当作一个词；<code>from:handle</code> 只看一个人写的。也可以贴一条帖子的链接。
      </Empty>
    );
  }
  const path = `/search/posts?q=${encodeURIComponent(q)}` as const;
  return <Feed key={path} path={path} empty="存下的帖子里没有找到。这里只搜本地的，不会去 X 上找。" />;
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
