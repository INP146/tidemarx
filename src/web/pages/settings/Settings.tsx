import { useEffect, useState } from "react";
import { FiPlus } from "react-icons/fi";
import type { AccountSummary, SiteSettings, TimeZoneBody } from "../../../shared/api";
import type { CollectorOverview } from "../../../shared/collector";
import { errorMessage, logout, sendJson, useApi, useDataChanged, useSettings, useStartTracking } from "../../api";
import { browserTimeZone, timeZoneLabel } from "../../timeZone";
import { Empty, ErrorBox, Header, Loading, Section } from "../../components";
import { AccountRow } from "./accountRow";
import { LoginRow } from "./logins";
import { AddLoginDialog } from "./addLoginDialog";
import { MediaSection } from "./mediaStorage";
import { ChoiceSelect, Notice } from "./parts";
import { UpdateSection } from "./update";

const POLL_MS = 3000;

/** 设置页：被追踪账号的自动采集开关，以及登录到采集服务（twscrape worker）里的采集账号。 */
export function SettingsPage({ accounts }: { accounts: AccountSummary[] }) {
  const [nonce, setNonce] = useState(0);
  const reload = () => setNonce((n) => n + 1);
  const overview = useApi<CollectorOverview>("/collector", nonce);

  // 有采集在进行时，定时刷新，直到出结果。
  const running =
    overview.status === "ok" &&
    (overview.data.autoCollect.some((a) => a.running) || overview.data.posts.some((p) => p.running !== null));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNonce((n) => n + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <>
      <Header title="设置" subtitle="采集" />
      {overview.status === "loading" && <Loading />}
      {overview.status === "error" && <ErrorBox message={overview.message} />}
      {overview.status === "ok" && <SettingsBody accounts={accounts} overview={overview.data} reload={reload} />}
      <MediaSection />
      <TimeZoneSection />
      <UpdateSection />
      <LoginSection />
    </>
  );
}

/** 跟着服务器的时区（没设过时就是它）。 */
const FOLLOW_SERVER = "";

/**
 * 按哪个时区算日子：日期和时间的显示、日期范围、概览按天和周分段都用它，在哪个时区打开页面都一样。
 * 默认跟着服务器的时区。见 docs/architecture.md「时区」。
 */
function TimeZoneSection() {
  const { settings, update } = useSettings();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const browser = browserTimeZone();
  const zones = Intl.supportedValuesOf("timeZone");
  const named = (zone: string) => `${zone}（${timeZoneLabel(zone)}）`;
  const items = [
    { value: FOLLOW_SERVER, label: `跟着服务器：${named(settings.serverTimeZone)}` },
    // 设过的时区不在浏览器的列表里（别名）时也要能显示出来。
    ...(settings.chosenTimeZone && !zones.includes(settings.chosenTimeZone) ? [settings.chosenTimeZone] : []),
    ...zones,
  ].map((z) => (typeof z === "string" ? { value: z, label: named(z) } : z));
  const choose = async (zone: string) => {
    setSaving(true);
    setError(null);
    try {
      update(await sendJson<SiteSettings>("PUT", "/settings/time-zone", { timeZone: zone === FOLLOW_SERVER ? null : zone } satisfies TimeZoneBody));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Section
      title="时区"
      aside={<ChoiceSelect label="按哪个时区算日子" items={items} value={settings.chosenTimeZone ?? FOLLOW_SERVER} disabled={saving} onChange={(z) => void choose(z)} />}
    >
      <p className="x-settings-intro">
        日期和时间的显示、日期范围、概览按天和周分段，都按这个时区算，在哪里打开页面都一样。默认跟着运行服务的机器。
        {browser !== settings.timeZone && `这个浏览器在 ${named(browser)}，和它不同，页面上的时间都是${timeZoneLabel(settings.timeZone)}。`}
      </p>
      {error && <p className="x-form-error">{error}</p>}
    </Section>
  );
}

/** 退出登录。密码只能在服务器上用 tidemarx password 改（改了以后所有设备都要重新登录）。 */
function LoginSection() {
  const [error, setError] = useState<string | null>(null);
  return (
    <Section
      title="登录"
      aside={
        <button type="button" className="x-outline-button" onClick={() => logout().catch((e: unknown) => setError(errorMessage(e)))}>
          退出登录
        </button>
      }
    >
      <p className="x-settings-intro">
        登录 30 天不用会过期。要改密码，在运行服务的机器上执行 <code>tidemarx password</code>，改完所有设备都要重新登录。
      </p>
      {error && <p className="x-form-error">{error}</p>}
    </Section>
  );
}

function SettingsBody({ accounts, overview, reload }: { accounts: AccountSummary[]; overview: CollectorOverview; reload: () => void }) {
  const workerUp = overview.worker.status === "ok";
  const [adding, setAdding] = useState(false);
  const startTracking = useStartTracking();
  const dataChanged = useDataChanged();
  // 确认试跑会写入快照：账号的人数、快照数跟着变，外壳的账号列表也要刷新。
  const reloadAll = () => {
    reload();
    dataChanged();
  };
  const selfLoginOf = (accountId: string) => overview.logins.find((l) => l.role.kind === "self" && l.role.accountId === accountId);
  const alts = overview.logins.filter((l) => l.role.kind === "alt");
  // 停止追踪的账号不再采集，在“账号”页里恢复。
  const tracked = accounts.filter((a) => a.stoppedAt === null);
  // 还没有自己采集账号的被追踪账号，添加时可以选它们。
  const selfCandidates = tracked.filter((a) => !selfLoginOf(a.id));

  return (
    <>
      {overview.worker.status === "unreachable" && (
        <Notice tone="warn" title="采集服务没有运行">
          现在只能导入归档，不能自动采集，也不能补全名字和头像。{overview.worker.message}
        </Notice>
      )}

      <Section
        title="自动采集"
        aside={
          <button type="button" className="x-outline-button" onClick={startTracking}>
            <FiPlus />
            追踪账号
          </button>
        }
      >
        <p className="x-settings-intro">
          每个账号的关注和帖子各开各的，默认都关闭。公开账号（包括你自己的）用“追踪账号”按 handle 添加。
          默认用小号拉，被追踪的账号自己不发任何请求；小号看不到锁推账号，锁推账号要改成用它自己的号（遇到锁推时这次会跳过）。
        </p>
        <p className="x-settings-intro">
          <strong>关注</strong>：定时拉关注者和正在关注列表，和上一次快照比对。第一次先试跑、只比对不写入，你确认结果后才开始。关闭时只能靠手动导入归档，两份之间关注了又取关的人看不到。
          <strong>帖子</strong>：定时存下新的帖子，被引用、转发的原帖也存。图片和视频默认下载到这台机器上，X 上删了也还在；视频很占空间，不想要可以关掉。
        </p>
        {tracked.length === 0 ? (
          <Empty>还没有被追踪的账号。用“追踪账号”按 handle 添加一个公开账号，或者导入自己的归档。</Empty>
        ) : (
          <div className="x-list">
            {tracked.map((a) => {
              const auto = overview.autoCollect.find((x) => x.accountId === a.id);
              const posts = overview.posts.find((x) => x.accountId === a.id);
              return auto && posts ? (
                <AccountRow key={a.id} account={a} auto={auto} posts={posts} login={selfLoginOf(a.id)} alts={alts} workerUp={workerUp} reload={reloadAll} />
              ) : null;
            })}
          </div>
        )}
      </Section>

      <Section
        title="采集账号"
        aside={
          <button type="button" className="x-outline-button" onClick={() => setAdding(true)} disabled={!workerUp}>
            <FiPlus />
            添加
          </button>
        }
      >
        <p className="x-settings-intro">
          小号用来查名字和头像，以及拉公开账号的列表和帖子；被追踪账号自己的登录只用来拉它自己的（锁推账号需要）。cookie 只保存在采集服务里，添加后页面上不会再显示。
        </p>
        {!workerUp ? (
          <Empty>采集服务没有运行，看不到采集账号。</Empty>
        ) : overview.logins.length === 0 ? (
          <Empty>还没有采集账号。</Empty>
        ) : (
          <div className="x-logins">
            {overview.logins.map((l) => (
              <LoginRow key={l.userId} login={l} accounts={accounts} autoCollect={overview.autoCollect} workerUp={workerUp} reload={reload} />
            ))}
          </div>
        )}
      </Section>

      <AddLoginDialog
        open={adding}
        onOpenChange={setAdding}
        candidates={selfCandidates}
        onAdded={() => {
          setAdding(false);
          reload();
        }}
      />
    </>
  );
}
