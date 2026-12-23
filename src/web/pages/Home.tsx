import { Link } from "wouter";
import type { FeedFilter } from "../../shared/api";
import { Header } from "../components";
import { Feed } from "../posts";

/** 首页：全部被追踪账号的帖子，从新到旧。没有账号存帖子时没有这一页（见 shell/routes.tsx）。 */
export function HomePage({ filter }: { filter: FeedFilter }) {
  return (
    <>
      <Header
        tabsLabel="首页内容"
        tabs={[
          { id: "posts", href: "/", label: "帖子", active: filter === "posts" },
          { id: "replies", href: "/replies", label: "回复", active: filter === "replies" },
        ]}
      />
      <Feed
        key={filter}
        path={`/posts?filter=${filter}`}
        empty={
          filter === "posts" ? (
            <>
              还没有存下帖子。打开同步后要等几分钟，进度在<Link href="/tasks">任务</Link>里看。
            </>
          ) : (
            <>
              还没有存下回复。要存哪几类在<Link href="/accounts">账号</Link>里各自的采集设置中选。
            </>
          )
        }
      />
    </>
  );
}
