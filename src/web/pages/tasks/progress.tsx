import type { ReactNode } from "react";
import { FiAlertTriangle, FiFilm, FiImage } from "react-icons/fi";
import { Link } from "wouter";
import type { MediaActivity, MediaKind } from "../../../shared/api";
import type { CollectorActivity, CollectorOverview, CollectRunPage, FollowSchedule, PostGapsProgress, PostGroupProgress, RoundMember } from "../../../shared/collector";
import { sendJson, usePolling } from "../../api";
import { useAction } from "../../collect/schedule";
import { Empty, ErrorBox, Loading, personUrl, Section } from "../../components";
import { formatBytes, formatClock, formatCount, formatDuration, formatUntil } from "../../format";
import { AccountAvatar, UserAvatar, useProfile } from "../../profiles";
import { FinishedRun, percentText, ProgressTrack, RunningRun } from "./runs";

// 任务页的“进度”：上面几张卡片（各同步分组这一轮、图片和视频、关注），下面是正在进行的采集和最近做完的几次。
// 一张卡片只有一个大数字；没有事的卡片不显示，平常的情况不写，出了问题才写。各块各查各的接口，一块出错不影响别的。见 docs/architecture.md「前端」。

/** 有事在做时查得勤，平时慢慢查，定时的开始了也能看到。 */
const BUSY_MS = 3000;
const IDLE_MS = 15_000;
/** 正在下载时：一张图片往往不到一秒，视频要看得出在往前走。 */
const DOWNLOADING_MS = 1000;
/** 下面列出最近做完的几次，其余的在“记录”。 */
const RECENT = 5;

export function ProgressTab() {
  const [runs] = usePolling<CollectRunPage>("/collector/runs?state=running&limit=200", (d) => (d.total > 0 ? BUSY_MS : IDLE_MS));
  const [activity] = usePolling<CollectorActivity>("/collector/activity", (d) => (d.postGroups.some((g) => g.members.some((m) => m.state === "running")) ? BUSY_MS : IDLE_MS));
  const [media, reloadMedia] = usePolling<MediaActivity>("/media/activity", (d) => (d.active.length > 0 ? DOWNLOADING_MS : IDLE_MS));
  const [recent, reloadRecent] = usePolling<CollectRunPage>(`/collector/runs?state=finished&limit=${RECENT}`, () => IDLE_MS);
  const [overview] = usePolling<CollectorOverview>("/collector", () => IDLE_MS);

  if (runs.status === "loading" || activity.status === "loading" || media.status === "loading") return <Loading />;
  const groups = activity.status === "ok" ? activity.data.postGroups.filter((g) => g.accounts > 0) : [];
  const follows = activity.status === "ok" && activity.data.follows.accounts > 0 ? activity.data.follows : null;
  return (
    <>
      {overview.status === "ok" && <Alerts overview={overview.data} />}
      {activity.status === "error" && <ErrorBox message={activity.message} />}
      {activity.status === "ok" && groups.length === 0 && !follows && (
        <Empty>
          还没有定时采集的账号。在<Link href="/accounts">账号</Link>的采集设置里打开。
        </Empty>
      )}
      <div className="x-boards">
        {groups.map((g) =>
          g.accounts <= SMALL_GROUP ? <SmallGroup key={g.id} group={g} title={groupTitle(g.name, groups.length === 1)} /> : <Round key={g.id} group={g} title={groupTitle(g.name, groups.length === 1)} />,
        )}
        {media.status === "ok" && <Media media={media.data} reload={reloadMedia} />}
        {follows && <Follows follows={follows} />}
      </div>
      {media.status === "error" && <ErrorBox message={media.message} />}
      {runs.status === "error" && <ErrorBox message={runs.message} />}
      {runs.status === "ok" && runs.data.total > 0 && (
        <Section title="正在采集">
          <div className="x-runs is-live">
            {runs.data.items.map((r) => (
              <RunningRun key={r.runId} run={r} />
            ))}
          </div>
        </Section>
      )}
      {recent.status === "error" && <ErrorBox message={recent.message} />}
      {recent.status === "ok" && recent.data.total > 0 && (
        <Section title="最近完成" aside={recent.data.total > RECENT && <Link href="/tasks/history">全部记录</Link>}>
          <div className="x-runs">
            {recent.data.items.map((r) => (
              <FinishedRun key={r.runId} run={r} reload={reloadRecent} />
            ))}
          </div>
        </Section>
      )}
      {activity.status === "ok" && activity.data.gaps.pending > 0 && <Gaps gaps={activity.data.gaps} />}
    </>
  );
}

/** 采集账号都好好的时候什么也不写，用不了的才提醒。 */
function Alerts({ overview: { worker, logins } }: { overview: CollectorOverview }) {
  const alerts = [
    ...(worker.status === "unreachable" ? ["采集服务没有响应，采集都停着，恢复后自动继续"] : []),
    ...logins.flatMap((l) =>
      l.status === "invalid" ? [`@${l.username} 的 cookie 失效了`] : l.status === "rate_limited" ? [`@${l.username} 被 X 限流${l.limitedUntil ? `，${formatClock(l.limitedUntil)} 恢复` : ""}`] : [],
    ),
  ];
  if (alerts.length === 0) return null;
  return (
    <ul className="x-board-alerts" role="status">
      {alerts.map((text) => (
        <li key={text}>
          <FiAlertTriangle aria-hidden />
          {text}
          {logins.some((l) => l.status === "invalid" && text.startsWith(`@${l.username} `)) && <Link href="/settings">去更新</Link>}
        </li>
      ))}
    </ul>
  );
}

/** 一张卡片：名字和一句补充，大数字和它的单位，内容，最下面一行小字（左右各一段）。 */
function Board(props: { title: string; note?: ReactNode; value: ReactNode; unit?: ReactNode; wide?: boolean; children?: ReactNode; left?: ReactNode; right?: ReactNode }) {
  return (
    <section className={props.wide ? "x-board is-wide" : "x-board"}>
      <header>
        <h2>{props.title}</h2>
        {props.note && <span className="num">{props.note}</span>}
      </header>
      <p className="x-board-value num">
        <strong>{props.value}</strong>
        {props.unit && <span>{props.unit}</span>}
      </p>
      {props.children}
      {(props.left || props.right) && (
        <footer className="num">
          <span>{props.left}</span>
          <span>{props.right}</span>
        </footer>
      )}
    </section>
  );
}

/** 大数字只放大数字，“分钟后”这些字小一号。 */
const BigDuration = ({ text }: { text: string }) => text.split(/(\d+)/).map((part, i) => (i % 2 === 1 ? part : <small key={i}>{part}</small>));

/** 几个账号，每个带一句短的（几点、怎么样了）。三个以内横着写成一行一个，多了头像在上、字在下排成一排。 */
function Lineup({ people }: { people: { accountId: string; username: string; text: string; danger?: boolean }[] }) {
  return (
    <ol className={people.length <= SMALL_GROUP ? "x-lineup is-few" : "x-lineup"}>
      {people.map((p) => (
        <li key={p.accountId}>
          <Link href={personUrl(p.accountId)}>
            <AccountAvatar userId={p.accountId} name={p.username} />
            <strong>@{p.username}</strong>
            <span className={p.danger ? "num x-text-danger" : "num"}>{p.text}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

// ---- 帖子的同步分组 ----

/** 只有一个分组时不用靠名字区分，叫“帖子”，和旁边的“关注”对得上。 */
const groupTitle = (name: string, only: boolean) => (only ? "帖子" : name);

/** 这么多账号以内，“这一轮过了几个”说明不了什么，改成写多久后轮到谁、每个账号怎么样了。 */
const SMALL_GROUP = 3;

/** 一个账号一个头像排成一面墙：超过前一个数就占满一行，再多用小头像，再多就只画一条。 */
const WALL = { wide: 40, dense: 120, max: 400 };
const STATE_LABEL: Record<RoundMember["state"], string> = { ok: "同步过了", failed: "失败了", skipped: "跳过了", running: "正在同步", remaining: "还没轮到" };

function Overdue({ hours }: { hours: number }) {
  return (
    <span className="x-text-danger" title="可以加长周期，或者减少账号；服务刚停过一阵的话，等它轮完就好。">
      忙不过来，最久的 {formatCount(hours)} 小时没同步
    </span>
  );
}

function SmallGroup({ title, group: { intervalHours, accounts, members, next, waitingForPrevious, overdueHours } }: { title: string; group: PostGroupProgress }) {
  return (
    <Board
      title={title}
      note={accounts === 1 ? `每 ${intervalHours} 小时一次` : `${intervalHours} 小时一轮`}
      value={next ? <BigDuration text={formatUntil(next.at)} /> : <small>正在同步</small>}
      unit={next && (accounts === 1 ? "同步" : `轮到 @${next.username}`)}
      left={overdueHours !== null ? <Overdue hours={overdueHours} /> : next && waitingForPrevious && Date.parse(next.at) <= Date.now() && "等前一个做完"}
    >
      <Lineup people={members.map((m) => ({ ...m, text: memberText(m), danger: m.state === "failed" }))} />
    </Board>
  );
}

const memberText = ({ state, at }: RoundMember) =>
  state === "running" ? `${formatClock(at)} 开始同步` : state === "remaining" ? `约 ${formatClock(at)}` : `${formatClock(at)} ${STATE_LABEL[state]}`;

function Round({ title, group }: { title: string; group: PostGroupProgress }) {
  const { members, accounts, next, round } = group;
  const count = (state: RoundMember["state"]) => members.filter((m) => m.state === state).length;
  const through = accounts - count("remaining") - count("running");
  const failed = count("failed");
  return (
    <Board
      title={title}
      note={`${group.intervalHours} 小时一轮`}
      value={formatCount(through)}
      unit={
        <>
          / {formatCount(accounts)} 个账号
          {failed > 0 && (
            <Link href="/tasks/history?kind=posts&state=failed" className="x-text-danger">
              {formatCount(failed)} 个失败
            </Link>
          )}
        </>
      }
      wide={accounts > WALL.wide}
      left={group.overdueHours !== null ? <Overdue hours={group.overdueHours} /> : nextText(group)}
      right={round.endsAt ? `约 ${formatClock(round.endsAt)} 轮完` : next && "这一轮完了"}
    >
      {accounts > WALL.max ? (
        <ProgressTrack label={`“${group.name}”这一轮`} done={through} total={accounts} />
      ) : (
        <ul className={accounts > WALL.dense ? "x-wall is-dense" : "x-wall"} aria-label={`“${group.name}”这一轮`}>
          {members.map((m) => (
            <Member key={m.accountId} member={m} />
          ))}
        </ul>
      )}
    </Board>
  );
}

function nextText({ next, waitingForPrevious }: PostGroupProgress): string {
  if (!next) return "都在同步";
  const soon = Date.parse(next.at) <= Date.now();
  return `下一个 @${next.username}，${soon ? (waitingForPrevious ? "等前一个做完" : "马上") : formatUntil(next.at)}`;
}

function Member({ member: m }: { member: RoundMember }) {
  const profile = useProfile(m.accountId);
  const label = `@${m.username} ${STATE_LABEL[m.state]}，${m.state === "remaining" ? "大约 " : ""}${formatClock(m.at)}`;
  return (
    <li className={`is-${m.state}`}>
      <Link href={personUrl(m.accountId)} title={label} aria-label={label}>
        <UserAvatar profile={profile} size={32} fallbackName={m.username} />
      </Link>
    </li>
  );
}

function Gaps({ gaps: { pending, due, everyMinutes, batch } }: { gaps: PostGapsProgress }) {
  return (
    <p className="x-board-foot">
      另有 {formatCount(pending)} 条帖子没拿到内容，在慢慢补
      {due > 0 ? `，约 ${formatDuration(Math.ceil(due / batch) * everyMinutes * 60_000)}` : "，查过没成的过几个小时再试"}。
    </p>
  );
}

// ---- 图片和视频 ----

const MEDIA: Record<MediaKind, { label: string; icon: ReactNode }> = {
  photo: { label: "图片", icon: <FiImage aria-hidden /> },
  video: { label: "视频", icon: <FiFilm aria-hidden /> },
  gif: { label: "GIF", icon: <FiFilm aria-hidden /> },
};

/** 下载够这么多个、这么久，才按平均速度估还要多久。 */
const ESTIMATE_AFTER = { files: 10, ms: 10_000 };

function Media({ media, reload }: { media: MediaActivity; reload: () => void }) {
  const { active, batch, pending, retrying, failed, paused } = media;
  const { busy, error, run } = useAction(reload);
  const total = pending.photo + pending.video + pending.gif;
  if (total === 0 && failed === 0 && !batch) return null;
  /** 这一批还剩的：出过错在等下次的不算。 */
  const left = total - retrying;
  const finished = batch ? batch.done + batch.failed : 0;
  const kinds = (["photo", "video", "gif"] as const).filter((k) => pending[k] > 0).map((k) => `${MEDIA[k].label} ${formatCount(pending[k])}`);
  return (
    <Board
      title="图片和视频"
      note={batch && `${formatBytes(media.bytesPerSecond)}/秒`}
      value={formatCount(total)}
      unit={kinds.length === 0 ? "个待下载" : `个待下载 · ${kinds.join("，")}`}
      left={
        paused ? (
          <span className="x-text-danger">停着：{paused}</span>
        ) : batch ? (
          remainingTime(batch, left)
        ) : left > 0 ? (
          "1 分钟内开始"
        ) : (
          retrying > 0 && media.retryAt && `${formatClock(media.retryAt)} 再试`
        )
      }
      right={
        error ??
        (failed > 0 && (
          <>
            {formatCount(failed)} 个下载不了{" "}
            <button type="button" disabled={busy} onClick={() => run(() => sendJson("POST", "/media/retry"))}>
              重试
            </button>
          </>
        ))
      }
    >
      {batch && (
        <>
          <ProgressTrack label="这一批的下载" done={finished} total={finished + left} />
          <ul className="x-downloads">
            {active.map((d) => (
              <Download key={d.id} download={d} />
            ))}
          </ul>
        </>
      )}
    </Board>
  );
}

function remainingTime(batch: NonNullable<MediaActivity["batch"]>, left: number): string {
  const elapsed = Date.now() - Date.parse(batch.startedAt);
  const finished = batch.done + batch.failed;
  return finished < ESTIMATE_AFTER.files || elapsed < ESTIMATE_AFTER.ms ? "正在下载" : `约 ${formatDuration((elapsed / finished) * left)}下载完`;
}

/** 正在下载的一个：底色从左往右填，就是它的进度。 */
function Download({ download: d }: { download: MediaActivity["active"][number] }) {
  const author = useProfile(d.authorId);
  const { label, icon } = MEDIA[d.kind];
  return (
    <li>
      <Link href={`/posts/${d.postId}`} title={`${formatBytes(d.bytes)}${d.total === null ? "" : ` / ${formatBytes(d.total)}`}`}>
        <ProgressTrack label={`${label}的下载`} done={d.bytes} total={d.total} />
        {icon}
        <span>{author?.username ? `@${author.username}` : label}</span>
        <span className="num">{d.total === null ? formatBytes(d.bytes) : `${formatBytes(d.total)} · ${percentText(d.bytes, d.total)}`}</span>
      </Link>
    </li>
  );
}

// ---- 关注 ----

function Follows({ follows: { accounts, upcoming } }: { follows: FollowSchedule }) {
  const next = upcoming[0]!;
  return (
    <Board
      title="关注"
      note={accounts > upcoming.length && `${formatCount(accounts)} 个账号定时采集`}
      value={<BigDuration text={formatUntil(next.at)} />}
      unit={accounts === 1 ? "采集" : `轮到 @${next.username}`}
    >
      <Lineup people={upcoming.map((u) => ({ ...u, text: formatClock(u.at) }))} />
    </Board>
  );
}
