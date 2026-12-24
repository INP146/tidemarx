import { useContext, useState, type CSSProperties, type ReactNode } from "react";
import { FiMoreHorizontal } from "react-icons/fi";
import { Link } from "wouter";
import type { AccountSummary, DiskSpace, MediaStorage, SiteStats, SiteStorage } from "../../shared/api";
import { useApi } from "../api";
import { CollectPanel } from "../collect/collectPanel";
import { ErrorBox, Header, InfoPopover, Loading, Section, UserCell } from "../components";
import { formatBytes, formatCount, formatDate, formatExact } from "../format";
import { profileName, useProfile } from "../profiles";
import { Accounts } from "../shell/accountsContext";
import { formatRunway, percent, runwayDays } from "../storage";

/** 整站的统计：数据占了多少空间、被谁占的、还能撑多久，和存了多少条。单个账号的走势在它的概览里。 */
export function StatsPage() {
  const storage = useApi<SiteStorage>("/stats/storage");
  const media = useApi<MediaStorage>("/media");
  const stats = useApi<SiteStats>("/stats");
  const failed = [storage, media, stats].find((r) => r.status === "error");
  return (
    <>
      <Header title="统计" subtitle="整站的数据" />
      {failed?.status === "error" ? (
        <ErrorBox message={failed.message} />
      ) : storage.status !== "ok" || media.status !== "ok" || stats.status !== "ok" ? (
        <Loading />
      ) : (
        <>
          <StorageSummary storage={storage.data} media={media.data} />
          {storage.data.accounts.length > 0 && <ByAccount storage={storage.data} />}
          {storage.data.largest.length > 0 && <Largest files={storage.data.largest} />}
          <Records stats={stats.data} />
        </>
      )}
    </>
  );
}

const KIND_LABEL = { photo: "图片", video: "视频", gif: "GIF" } as const;
/** 分段条和图例都从大到小排；颜色跟着类型走，不随名次变。 */
const PARTS = [
  { key: "photo", label: "图片", color: "var(--storage-orange)" },
  { key: "video", label: "视频", color: "var(--storage-red)" },
  { key: "gif", label: "GIF", color: "var(--storage-yellow)" },
  { key: "database", label: "数据库", color: "var(--storage-green)" },
  { key: "backups", label: "升级前的备份", color: "var(--storage-gray)" },
] as const;

function StorageSummary({ storage, media }: { storage: SiteStorage; media: MediaStorage }) {
  const parts = PARTS.map((p) => ({ ...p, ...storage.parts[p.key] })).filter((p) => p.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const total = parts.reduce((sum, p) => sum + p.bytes, 0);
  const separate = storage.mediaDisk !== "same";
  const mediaDisk = storage.mediaDisk === "same" ? storage.disk : storage.mediaDisk;
  const days = mediaDisk && runwayDays(mediaDisk.freeBytes, storage);
  const hasMedia = media.done + media.pending + media.failed + media.skipped > 0;
  return (
    <section className="x-overview x-storage" aria-labelledby="storage-heading">
      <div className="x-storage-title">
        <h2 id="storage-heading">储存空间</h2>
        <InfoPopover label="储存空间算了哪些" align="start">
          <div className="x-info-notes">
            <p>图片和视频只算下载好的。数据库含采集服务的库。</p>
            <p>不含 tidemarx 程序本身和日志。</p>
          </div>
        </InfoPopover>
      </div>

      <div className="x-overview-chart x-storage-card">
        <div className="x-storage-total">
          <strong>{formatBytes(total)}</strong>
          <span>数据一共占用</span>
        </div>
        <div className="x-storage-bar" aria-hidden>
          {parts.map((p) => (
            <i key={p.key} style={{ flexGrow: p.bytes, background: p.color }} title={`${p.label} ${formatBytes(p.bytes)}（${percent(p.bytes, total)}）`} />
          ))}
        </div>
        <dl className="x-storage-parts">
          {parts.map((p) => (
            <div key={p.key}>
              <dt>
                <i className="key" style={{ background: p.color }} />
                {p.label}
                {"files" in p && <small>{formatCount(p.files)} 个</small>}
              </dt>
              <dd className="num">
                {formatBytes(p.bytes)}
                <small>{percent(p.bytes, total)}</small>
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <dl className="x-overview-metrics" aria-label="磁盘和增长">
        <DiskMetric label={separate ? "图片和视频的盘还剩" : "磁盘还剩"} disk={mediaDisk} missing={separate ? "找不到这块盘" : "读不到"} />
        {separate && <DiskMetric label="数据库的盘还剩" disk={storage.disk} missing="读不到" />}
        {hasMedia && (
          <>
            <Metric
              label={`每 ${storage.recentDays} 天新增`}
              value={formatBytes(storage.recentBytes)}
              note="图片和视频，估算"
              info={
                <>
                  <p>最近 {storage.recentDays} 天里发布、转发的帖子带来的图片和视频，只算下载好的。</p>
                  <p>按发布的时间算，所以第一次同步、全量扫描和导入带来的旧帖子不会把它算高。数据库的增长没算。</p>
                </>
              }
            />
            <Metric
              label="照这样还能用"
              value={days === null ? "—" : formatRunway(days)}
              note={days === null ? (mediaDisk ? "最近没有新增" : "不知道还剩多少") : "估算"}
              info={
                <>
                  <p>剩余空间按上面的速度用完要多久。剩下不到 {formatBytes(storage.reservedBytes)} 时就停止下载，已经扣掉这一份。</p>
                  <p>没算等着下载的旧图片和视频，也没算这块盘上别的东西。</p>
                </>
              }
            />
          </>
        )}
      </dl>

      {(media.paused || media.pending > 0 || media.failed > 0) && (
        <p className="x-storage-note">
          {media.paused && <span className="x-text-danger">下载停着：{media.paused}。</span>}
          {media.pending > 0 && `还有 ${formatCount(media.pending)} 个图片和视频等着下载，大小要下载了才知道。`}
          {media.failed > 0 && (
            <>
              {formatCount(media.failed)} 个下载不了，可以在<Link href="/settings">设置</Link>里重试。
            </>
          )}
        </p>
      )}
    </section>
  );
}

function DiskMetric({ label, disk, missing }: { label: string; disk: DiskSpace | null; missing: string }) {
  return <Metric label={label} value={disk ? formatBytes(disk.freeBytes) : "—"} note={disk ? `共 ${formatBytes(disk.totalBytes)}，剩 ${percent(disk.freeBytes, disk.totalBytes)}` : missing} />;
}

function Metric({ label, value, note, info }: { label: string; value: string; note: string; info?: ReactNode }) {
  return (
    <div className="x-overview-metric">
      <dt className="x-storage-title">
        {label}
        {info && (
          <InfoPopover label={`${label}是怎么算的`}>
            <div className="x-info-notes">{info}</div>
          </InfoPopover>
        )}
      </dt>
      <dd>
        <div className="x-overview-metric-value">
          <strong>{value}</strong>
        </div>
        <span className="x-overview-metric-note">{note}</span>
      </dd>
    </div>
  );
}

/** 先列几个，其余点“显示全部”。 */
const SHOWN = 5;

function ByAccount({ storage }: { storage: SiteStorage }) {
  const [all, setAll] = useState(false);
  const accounts = useContext(Accounts);
  const known = new Map(accounts.status === "ok" ? accounts.data.map((a) => [a.id, a]) : []);
  const most = storage.accounts[0]!.bytes;
  return (
    <Section
      title={
        <span className="x-storage-title">
          哪些账号占得多
          <InfoPopover label="账号占用是怎么算的" align="start">
            <div className="x-info-notes">
              <p>这个账号的帖子、转发的原帖、引用的帖子里，下载好的图片和视频。</p>
              <p>几个账号都带来同一条时，文件只存一份，但各算一次，所以加起来可能比总数大。</p>
              <p>不想再下载某个账号的，在它右边的“···”里关掉“下载图片和视频”。已经下载的会留着。</p>
            </div>
          </InfoPopover>
        </span>
      }
    >
      <div className="x-user-list">
        {(all ? storage.accounts : storage.accounts.slice(0, SHOWN)).map((a) => (
          <AccountUsage key={a.id} usage={a} most={most} account={known.get(a.id)} />
        ))}
      </div>
      {storage.accounts.length > SHOWN && (
        <button type="button" className="x-card-more" onClick={() => setAll((v) => !v)}>
          {all ? "收起" : `显示全部 ${formatCount(storage.accounts.length)} 个`}
        </button>
      )}
    </Section>
  );
}

function AccountUsage({ usage, most, account }: { usage: SiteStorage["accounts"][number]; most: number; account: AccountSummary | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <UserCell
      userId={usage.id}
      known={account}
      compact
      aside={<strong className="num">{formatBytes(usage.bytes)}</strong>}
      meta={
        <div className="x-storage-usage">
          <i aria-hidden style={{ "--share": usage.bytes / most } as CSSProperties} />
          <span className="num">{formatCount(usage.files)} 个文件</span>
        </div>
      }
      menu={
        // 停止追踪的不再下载，没有可改的。
        account?.stoppedAt === null && (
          <CollectPanel
            account={account}
            open={open}
            onOpenChange={setOpen}
            openOnHover
            trigger={
              <button type="button" className="x-icon-button x-cell-menu" aria-label={`@${account.username} 的采集设置`}>
                <FiMoreHorizontal />
              </button>
            }
          />
        )
      }
    />
  );
}

function Largest({ files }: { files: SiteStorage["largest"] }) {
  return (
    <Section title="最大的文件">
      <ol className="x-storage-files">
        {files.map((f) => (
          <li key={f.id}>
            <Link href={`/posts/${f.postId}`}>
              <span className="x-storage-file-kind">{KIND_LABEL[f.kind]}</span>
              <span className="x-storage-file-post">
                <AuthorName userId={f.authorId} /> · {formatDate(f.postedAt)}
              </span>
              <strong className="num">{formatBytes(f.bytes)}</strong>
            </Link>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function AuthorName({ userId }: { userId: string }) {
  return <>{profileName(useProfile(userId)) ?? userId}</>;
}

/** 库里存了多少条。没有的那一类不显示一组 0。 */
function Records({ stats: { accounts, profiles, follows, posts } }: { stats: SiteStats }) {
  return (
    <Section title="存了多少">
      <div className="x-stats-groups">
        <Rows
          title="账号和人"
          rows={[
            ["追踪的账号", accounts.tracked],
            ["已停止追踪的", accounts.stopped],
            ["有资料的人", profiles.total],
            ["其中 X 上已查不到的", profiles.unavailable],
          ]}
        />
        {follows.snapshots > 0 && (
          <Rows
            title="关注"
            rows={[
              ["快照", follows.snapshots],
              ["在名单里出现过的人", follows.people],
              ["记下的关注", follows.followed],
              ["记下的取关", follows.unfollowed],
            ]}
          />
        )}
        {(posts.stored > 0 || posts.accounts > 0) && (
          <Rows
            title="帖子"
            rows={[
              ["追踪的账号写的", posts.own],
              ["追踪的账号转发的", posts.reposts],
              ["存下内容的（含别人的原帖）", posts.stored],
              ["还在等着补内容的", posts.gaps],
            ]}
          />
        )}
      </div>
    </Section>
  );
}

function Rows({ title, rows }: { title: string; rows: [label: string, value: number][] }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl className="x-stats">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="num" title={formatExact(value)}>{formatCount(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
