import { useState } from "react";
import { FiPlus } from "react-icons/fi";
import type { AccountSummary, SiteSettings, TimeZoneBody } from "../../../shared/api";
import type { CollectorOverview } from "../../../shared/collector";
import { errorMessage, sendJson, useApi, useDataChanged, useSettings } from "../../api";
import { browserTimeZone, timeZoneLabel } from "../../timeZone";
import { Empty, ErrorBox, Header, Loading, Section } from "../../components";
import { LoginRow } from "./logins";
import { AddLoginDialog } from "./addLoginDialog";
import { MediaSetting } from "./mediaStorage";
import { ChoiceSelect, Notice, SettingList, SettingRow } from "./parts";
import { PostGroupsSetting } from "./postGroups";
import { UpdateSetting } from "./update";

/** 设置页：全站的设置。每个账号采什么、关注多久一次在它自己的采集设置里（src/web/collect/）。 */
export function SettingsPage({ accounts }: { accounts: AccountSummary[] }) {
  const [nonce, setNonce] = useState(0);
  const reload = () => setNonce((n) => n + 1);
  const overview = useApi<CollectorOverview>("/collector", nonce);

  return (
    <>
      <Header title="设置" />
      {overview.status === "loading" && <Loading />}
      {overview.status === "error" && <ErrorBox message={overview.message} />}
      {overview.status === "ok" && <SettingsBody accounts={accounts} overview={overview.data} reload={reload} />}
      <Section title="通用">
        <TimeZoneSetting />
        <MediaSetting />
      </Section>
      <Section title="系统">
        <UpdateSetting />
        <SettingRow
          title="登录密码"
          description={
            <>
              在运行服务的机器上执行 <code>tidemarx password</code> 修改，改完所有设备都要重新登录。
            </>
          }
          details={
            <>
              <p>登录 30 天不用会过期。</p>
              <p>密码只能在服务器上改，网页上不能改。</p>
            </>
          }
        />
      </Section>
    </>
  );
}

/** 跟着服务器的时区（没设过时就是它）。 */
const FOLLOW_SERVER = "";

/**
 * 按哪个时区算日子：日期和时间的显示、日期范围、概览按天和周分段都用它，在哪个时区打开页面都一样。
 * 默认跟着服务器的时区。见 docs/architecture.md「时区」。
 */
function TimeZoneSetting() {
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
    <SettingRow
      title="时区"
      description={
        <>
          页面上的日期和时间都按它算，在哪里打开都一样。
          {browser !== settings.timeZone && `这个浏览器在 ${named(browser)}，和它不同。`}
        </>
      }
      details={
        <>
          <p>日期范围、概览按天和周分段也按它算。</p>
          <p>默认跟着运行服务的机器，不跟着打开页面的浏览器。</p>
        </>
      }
      control={<ChoiceSelect label="按哪个时区算日子" items={items} value={settings.chosenTimeZone ?? FOLLOW_SERVER} disabled={saving} onChange={(z) => void choose(z)} />}
    >
      {error && <p className="x-form-error">{error}</p>}
    </SettingRow>
  );
}

function SettingsBody({ accounts, overview, reload }: { accounts: AccountSummary[]; overview: CollectorOverview; reload: () => void }) {
  const workerUp = overview.worker.status === "ok";
  // 账号进出分组会影响别处（有没有首页、详情页的标签），全站一起刷新，这一页也在内。
  const dataChanged = useDataChanged();
  const [adding, setAdding] = useState(false);
  // 还没有自己采集账号的、在追踪的账号，添加时可以选它们。
  const selfCandidates = accounts.filter((a) => a.stoppedAt === null && !overview.logins.some((l) => l.role.kind === "self" && l.role.accountId === a.id));

  return (
    <>
      {overview.worker.status === "unreachable" && (
        <Notice tone="warn" title="采集服务没有运行">
          现在只能导入归档，不能自动采集，也不能补全名字和头像。{overview.worker.message}
        </Notice>
      )}

      <Section title="采集">
        <SettingRow
          title="采集账号"
          description="小号用来拉公开账号的数据；锁推账号要用它自己的登录，只拉它自己的。"
          details={
            <>
              <p>小号还用来查名字和头像。</p>
              <p>每个账号采什么、用哪个号，在“账号”列表的“···”或它的详情页里设。</p>
              <p>cookie 只保存在采集服务里，添加后页面上不会再显示。</p>
            </>
          }
          control={
            <button type="button" className="x-outline-button" onClick={() => setAdding(true)} disabled={!workerUp}>
              <FiPlus />
              添加
            </button>
          }
        >
          <SettingList>
            {!workerUp ? (
              <Empty>采集服务没有运行，看不到采集账号。</Empty>
            ) : overview.logins.length === 0 ? (
              <Empty>还没有采集账号。</Empty>
            ) : (
              overview.logins.map((l) => <LoginRow key={l.userId} login={l} accounts={accounts} autoCollect={overview.autoCollect} workerUp={workerUp} reload={reload} />)
            )}
          </SettingList>
        </SettingRow>
        <PostGroupsSetting accounts={accounts} overview={overview} reload={dataChanged} />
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
