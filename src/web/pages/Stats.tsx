import type { SiteStats } from "../../shared/api";
import { useApi } from "../api";
import { ErrorBox, Header, Loading, Section } from "../components";
import { formatBytes, formatCount, formatExact } from "../format";

/** 整站的数据有多少。单个账号的走势在它的概览里。 */
export function StatsPage() {
  const stats = useApi<SiteStats>("/stats");
  return (
    <>
      <Header title="统计" subtitle="整站的数据" />
      {stats.status === "loading" && <Loading />}
      {stats.status === "error" && <ErrorBox message={stats.message} />}
      {stats.status === "ok" && <Numbers stats={stats.data} />}
    </>
  );
}

function Numbers({ stats: { accounts, profiles, follows, posts } }: { stats: SiteStats }) {
  return (
    <>
      <Section title="账号和人">
        <Rows
          rows={[
            ["追踪的账号", accounts.tracked],
            ["已停止追踪的", accounts.stopped],
            ["有资料的人", profiles.total],
            ["其中 X 上已查不到的", profiles.unavailable],
          ]}
        />
      </Section>
      <Section title="关注">
        <Rows
          rows={[
            ["有快照的账号", follows.accounts],
            ["快照", follows.snapshots],
            ["在名单里出现过的人", follows.people],
            ["记下的关注（含取关后又关注）", follows.followed],
            ["记下的取关", follows.unfollowed],
          ]}
        />
        <p className="x-stats-note">关注和取关不含每个账号第一次快照里已有的人；两个追踪的账号之间的，两边各算一次。</p>
      </Section>
      {/* 没存帖子的不显示一组 0。 */}
      {(posts.stored > 0 || posts.accounts > 0) && (
        <Section title="帖子">
          <Rows
            rows={[
              ["存了帖子的账号", posts.accounts],
              ["它们自己写的", posts.own],
              ["它们转发的", posts.reposts],
              ["存下内容的帖子（含被引用、被转发的原帖）", posts.stored],
              ["图片和视频", posts.media],
              ["其中下载好的", posts.mediaSaved],
              ["占用的空间", formatBytes(posts.mediaBytes)],
              ["还在等着补内容的", posts.gaps],
            ]}
          />
        </Section>
      )}
    </>
  );
}

function Rows({ rows }: { rows: [label: string, value: number | string][] }) {
  return (
    <dl className="x-stats">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="num" title={typeof value === "number" ? formatExact(value) : undefined}>{typeof value === "number" ? formatCount(value) : value}</dd>
        </div>
      ))}
    </dl>
  );
}
