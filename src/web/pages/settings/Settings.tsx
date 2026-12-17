import { useEffect, useState } from "react";
import { FiPlus } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import type { CollectorOverview } from "../../../shared/collector";
import { errorMessage, logout, useApi } from "../../api";
import { Empty, ErrorBox, Header, Loading, Section } from "../../components";
import { AutoCollectRow } from "./autoCollect";
import { LoginRow } from "./logins";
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
  const selfLoginOf = (accountId: string) => overview.logins.find((l) => l.role.kind === "self" && l.role.accountId === accountId);
  // 还没有自己采集账号的被追踪账号，添加时可以选它们。
  const selfCandidates = accounts.filter((a) => !selfLoginOf(a.id));

  return (
    <>
      {overview.worker.status === "unreachable" && (
        <Notice tone="warn" title="采集服务没有运行">
          现在只能导入归档，不能自动采集，也不能补全名字和头像。{overview.worker.message}
        </Notice>
      )}

      <Section title="自动采集" aside="默认关闭">
        <p className="x-settings-intro">
          打开后，用这个账号自己的登录定时拉它的关注者和正在关注列表，和上一次快照比对。第一次会先试跑、只比对不写入，你确认结果后才开始。
          关闭时，这个账号不会通过 twscrape 发出任何请求，只靠导入归档。
        </p>
        {accounts.length === 0 ? (
          <Empty>先导入一份归档，作为追踪的起点，才能打开自动采集。</Empty>
        ) : (
          <div className="x-list">
            {accounts.map((a) => {
              const auto = overview.autoCollect.find((x) => x.accountId === a.id);
              return auto ? (
                <AutoCollectRow key={a.id} account={a} auto={auto} login={selfLoginOf(a.id)} workerUp={workerUp} reload={reload} />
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
          每个采集账号只做一件事：小号只用来查名字和头像；被追踪的账号只用来拉它自己的列表。cookie 只保存在采集服务里，添加后页面上不会再显示。
        </p>
        {!workerUp ? (
          <Empty>采集服务没有运行，看不到采集账号。</Empty>
        ) : overview.logins.length === 0 ? (
          <Empty>还没有采集账号。</Empty>
        ) : (
          <div className="x-list">
            <div className="x-list-head x-cols-logins">
              <span>账号</span>
              <span>用途</span>
              <span>状态</span>
              <span className="right">最近使用</span>
              <span />
            </div>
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
