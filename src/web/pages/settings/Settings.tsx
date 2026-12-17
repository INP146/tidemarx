import { useEffect, useState } from "react";
import { FiPlus } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import type { CollectorOverview } from "../../../shared/collector";
import { errorMessage, logout, useApi, useDataChanged } from "../../api";
import { Empty, ErrorBox, Header, Loading, Section } from "../../components";
import { AutoCollectRow } from "./autoCollect";
import { LoginRow } from "./logins";
import { AddAccountDialog } from "./addAccountDialog";
import { AddLoginDialog } from "./addLoginDialog";
import { Notice } from "./parts";

const POLL_MS = 3000;

/** 设置页：被追踪账号的自动采集开关，以及登录到采集服务（twscrape worker）里的采集账号。 */
export function SettingsPage({ accounts }: { accounts: AccountSummary[] }) {
  const [nonce, setNonce] = useState(0);
  const reload = () => setNonce((n) => n + 1);
  const overview = useApi<CollectorOverview>("/collector", nonce);

  // 有试跑在进行时，定时刷新，直到出结果。
  const running =
    overview.status === "ok" && overview.data.autoCollect.some((a) => a.phase.kind === "trial" && a.phase.trial.status === "running");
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
      <LoginSection />
    </>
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
  const [tracking, setTracking] = useState(false);
  const dataChanged = useDataChanged();
  // 确认试跑会写入快照：账号的人数、快照数跟着变，外壳的账号列表也要刷新。
  const reloadAll = () => {
    reload();
    dataChanged();
  };
  const selfLoginOf = (accountId: string) => overview.logins.find((l) => l.role.kind === "self" && l.role.accountId === accountId);
  const alts = overview.logins.filter((l) => l.role.kind === "alt");
  // 还没有自己采集账号的被追踪账号，添加时可以选它们。
  const selfCandidates = accounts.filter((a) => !selfLoginOf(a.id));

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
          <button type="button" className="x-outline-button" onClick={() => setTracking(true)} disabled={!workerUp}>
            <FiPlus />
            追踪账号
          </button>
        }
      >
        <p className="x-settings-intro">
          打开后定时拉这个账号的关注者和正在关注列表，和上一次快照比对。第一次会先试跑、只比对不写入，你确认结果后才开始。
          默认用小号拉，被追踪的账号自己不发任何请求；小号看不到锁推账号的列表，锁推账号要改成用它自己的号（遇到锁推时这次会跳过）。
          关闭时只靠导入归档。没有归档的公开账号用“追踪账号”按 handle 添加，第一次采集就是起点。默认关闭。
        </p>
        {accounts.length === 0 ? (
          <Empty>还没有被追踪的账号。导入一份归档，或者用“追踪账号”按 handle 添加一个公开账号。</Empty>
        ) : (
          <div className="x-list">
            {accounts.map((a) => {
              const auto = overview.autoCollect.find((x) => x.accountId === a.id);
              return auto ? (
                <AutoCollectRow key={a.id} account={a} auto={auto} login={selfLoginOf(a.id)} alts={alts} workerUp={workerUp} reload={reloadAll} />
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
          小号用来查名字和头像，以及拉公开账号的列表；被追踪账号自己的登录只用来拉它自己的列表（锁推账号需要）。cookie 只保存在采集服务里，添加后页面上不会再显示。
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

      <AddAccountDialog
        open={tracking}
        onOpenChange={setTracking}
        onAdded={() => {
          setTracking(false);
          reloadAll();
        }}
      />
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
