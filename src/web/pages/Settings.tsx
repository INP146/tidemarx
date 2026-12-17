import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { FiAlertTriangle, FiCheck, FiChevronDown, FiMoreHorizontal, FiPlus, FiX } from "react-icons/fi";
import type { AccountSummary } from "../../shared/api";
import {
  type AddLoginBody,
  type AutoCollect,
  type AutoCollectBody,
  COLLECT_INTERVALS,
  COLLECT_JITTERS,
  type CollectorLogin,
  type CollectorOverview,
  type CollectorRole,
  CookieParseError,
  handleSchema,
  normalizeHandle,
  normalizeProxy,
  parseXCookies,
  proxySchema,
  type ReplaceCookiesBody,
  type SetProxyBody,
  type TrialKind,
  type TrialResult,
  type XCookies,
} from "../../shared/collector";
import { errorMessage, logout, sendJson, useApi } from "../api";
import { Avatar, Deltas, Empty, ErrorBox, Header, KIND_LABEL, Loading, Section } from "../components";
import { formatCount, formatDate, formatTime } from "../format";

const INTERVAL_ITEMS = COLLECT_INTERVALS.map((h) => ({ value: h, label: `每 ${h} 小时` }));
const JITTER_ITEMS = COLLECT_JITTERS.map((p) => ({ value: p, label: p === 0 ? "准点" : `浮动 ±${p}%` }));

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

// ---- 自动采集 ----

function AutoCollectRow(props: { account: AccountSummary; auto: AutoCollect; login?: CollectorLogin; workerUp: boolean; reload: () => void }) {
  const { account, auto, login, workerUp, reload } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = auto.phase.kind !== "off";

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const base = `/collector/accounts/${account.id}`;
  const save = (body: AutoCollectBody) => run(() => sendJson("PUT", `${base}/auto`, body));
  const schedule = { intervalHours: auto.intervalHours, jitterPercent: auto.jitterPercent };

  // 打开需要：采集服务在运行，并且有这个账号自己的、cookie 还有效的采集账号。关闭总是可以。
  const blocker = !workerUp
    ? "采集服务没有运行"
    : !login
      ? `还没有添加 @${account.username} 自己的采集账号`
      : login.status === "invalid"
        ? "采集账号的 cookie 失效了，先在下面更新"
        : null;

  return (
    <div className="x-auto">
      <div className="x-auto-row">
        <Avatar name={account.displayName || account.username} />
        <div className="x-auto-copy">
          <strong>{account.displayName || account.username}</strong>
          <span className="muted">@{account.username}</span>
          <span className="x-auto-status">{autoStatus(auto, enabled ? null : blocker)}</span>
        </div>
        <div className="x-auto-schedule">
          <ChoiceSelect
            label="采集间隔"
            items={INTERVAL_ITEMS}
            value={auto.intervalHours}
            disabled={busy}
            onChange={(h) => void save({ ...schedule, enabled, intervalHours: h })}
          />
          <ChoiceSelect
            label="采集时间的随机浮动"
            items={JITTER_ITEMS}
            value={auto.jitterPercent}
            disabled={busy}
            onChange={(p) => void save({ ...schedule, enabled, jitterPercent: p })}
          />
        </div>
        <Switch.Root
          className="x-switch"
          checked={enabled}
          disabled={busy || (!enabled && blocker !== null)}
          onCheckedChange={(checked) => void save({ ...schedule, enabled: checked })}
          aria-label={`@${account.username} 的自动采集`}
        >
          <Switch.Thumb className="x-switch-thumb" />
        </Switch.Root>
      </div>
      {auto.phase.kind === "trial" && auto.phase.trial.status === "ready" && (
        <TrialPanel
          result={auto.phase.trial.result}
          busy={busy}
          onConfirm={() => void run(() => sendJson("POST", `${base}/trial/confirm`))}
          onRetry={() => void run(() => sendJson("POST", `${base}/trial`))}
        />
      )}
      {auto.phase.kind === "trial" && auto.phase.trial.status === "failed" && (
        <div className="x-auto-actions">
          <button type="button" className="x-outline-button" disabled={busy} onClick={() => void run(() => sendJson("POST", `${base}/trial`))}>
            重新试跑
          </button>
        </div>
      )}
      {error && <p className="x-form-error">{error}</p>}
    </div>
  );
}

/** 开关下面那一行说明：现在处在哪一步。 */
function autoStatus(auto: AutoCollect, blocker: string | null): ReactNode {
  const last = auto.lastRun && (
    <>
      上次 {formatTime(auto.lastRun.at)}
      {auto.lastRun.ok ? " 成功" : <span className="x-text-danger"> 失败{auto.lastRun.message ? `：${auto.lastRun.message}` : ""}</span>}
    </>
  );
  switch (auto.phase.kind) {
    case "off":
      return blocker ?? "关闭，只靠导入归档";
    case "on":
      return (
        <>
          {auto.jitterPercent > 0 ? "约" : ""}每 {auto.intervalHours} 小时 · 下次 {formatTime(auto.phase.nextRunAt)}
          {last && <> · {last}</>}
        </>
      );
    case "trial": {
      const t = auto.phase.trial;
      if (t.status === "running") return `正在试跑（${formatTime(t.startedAt)} 开始），只比对不写入…`;
      if (t.status === "failed") return <span className="x-text-danger">试跑失败：{t.message}</span>;
      return "试跑完成，确认结果后开始定时采集";
    }
  }
}

function TrialPanel(props: { result: TrialResult; busy: boolean; onConfirm: () => void; onRetry: () => void }) {
  const { result } = props;
  const complete = result.follower.complete && result.following.complete;
  return (
    <div className="x-trial">
      <p className="muted">
        {formatTime(result.takenAt)} 拉到的列表，和 {formatDate(result.previousTakenAt)} 的快照比对（还没写入）：
      </p>
      <div className="x-trial-grid">
        <TrialKindCard label={KIND_LABEL.follower} kind={result.follower} />
        <TrialKindCard label={KIND_LABEL.following} kind={result.following} />
      </div>
      {!complete && (
        <Notice tone="danger" title="列表可能不全，不能确认">
          拉到的人数和资料里的人数对不上。照这个结果写入，缺的人会被记成取关。可以过一会儿重新试跑；一直对不上的话，这个账号先只靠导入归档。
        </Notice>
      )}
      <div className="x-auto-actions">
        <button type="button" className="x-solid-button" disabled={props.busy || !complete} onClick={props.onConfirm}>
          确认，开始定时采集
        </button>
        <button type="button" className="x-outline-button" disabled={props.busy} onClick={props.onRetry}>
          重新试跑
        </button>
      </div>
    </div>
  );
}

function TrialKindCard({ label, kind }: { label: string; kind: TrialKind }) {
  return (
    <div className="x-trial-card">
      <div className="x-trial-head">
        <strong>{label}</strong>
        {kind.complete ? (
          <span className="x-badge is-on">
            <FiCheck aria-hidden /> 人数吻合
          </span>
        ) : (
          <span className="x-badge is-danger">
            <FiAlertTriangle aria-hidden /> 人数不符
          </span>
        )}
      </div>
      <dl className="x-trial-stats">
        <dt>拉到</dt>
        <dd className="num">{formatCount(kind.fetched)}</dd>
        <dt>资料显示</dt>
        <dd className="num">{formatCount(kind.reported)}</dd>
        <dt>变化</dt>
        <dd>
          <Deltas up={kind.followed} down={kind.unfollowed} />
          {kind.refollowed > 0 && <span className="muted"> · 取关后又关注 {formatCount(kind.refollowed)}</span>}
        </dd>
      </dl>
    </div>
  );
}

/** 自动采集那一行的下拉选择（间隔、浮动）。 */
function ChoiceSelect<T extends number>(props: {
  label: string;
  items: { value: T; label: string }[];
  value: T;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  const { items, onChange } = props;
  return (
    <Select.Root<T> items={items} value={props.value} onValueChange={(next) => next !== null && onChange(next)} disabled={props.disabled} modal={false}>
      <Select.Trigger className="x-overview-select x-auto-select" aria-label={props.label}>
        <Select.Value />
        <Select.Icon>
          <FiChevronDown aria-hidden />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="x-overview-select-positioner" align="end" sideOffset={6} alignItemWithTrigger={false}>
          <Select.Popup className="x-overview-select-popup">
            <Select.List className="x-overview-select-list">
              {items.map((i) => (
                <Select.Item key={i.value} value={i.value} className="x-overview-select-item">
                  <Select.ItemText>{i.label}</Select.ItemText>
                  <Select.ItemIndicator className="x-overview-select-indicator">
                    <FiCheck aria-hidden />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

// ---- 采集账号 ----

function roleLabel(role: CollectorRole, accounts: AccountSummary[]) {
  if (role.kind === "lookup") return "查资料";
  const a = accounts.find((x) => x.id === role.accountId);
  return `采集 @${a?.username ?? role.accountId}`;
}

function LoginStatus({ login }: { login: CollectorLogin }) {
  switch (login.status) {
    case "active":
      return (
        <span className="x-status is-followed">
          <i />
          可用
        </span>
      );
    case "rate_limited":
      return (
        <span className="x-status is-refollowed">
          <i />
          限流{login.limitedUntil ? `至 ${formatTime(login.limitedUntil)}` : ""}
        </span>
      );
    case "invalid":
      return (
        <span className="x-status is-unfollowed">
          <i />
          cookie 失效
        </span>
      );
  }
}

function LoginRow(props: { login: CollectorLogin; accounts: AccountSummary[]; autoCollect: AutoCollect[]; workerUp: boolean; reload: () => void }) {
  const { login, accounts, workerUp, reload } = props;
  const [dialog, setDialog] = useState<"cookies" | "proxy" | "delete" | null>(null);
  const name = login.displayName || login.username;
  // 删掉被追踪账号自己的采集账号，它的自动采集也会停。
  const stops =
    login.role.kind === "self" && props.autoCollect.some((a) => a.accountId === (login.role as { accountId: string }).accountId && a.phase.kind !== "off");

  return (
    <div className="x-list-row x-cols-logins">
      <span className="x-login-who">
        <Avatar name={name} size={32} />
        <span className="x-login-copy">
          <strong>{name}</strong>
          <span>@{login.username}</span>
          <span className="x-login-proxy" title={login.proxy ?? undefined}>
            {login.proxy ? `代理 ${login.proxy}` : "不走代理"}
          </span>
        </span>
      </span>
      <span>
        <span className={login.role.kind === "self" ? "x-badge is-on" : "x-badge"}>{roleLabel(login.role, accounts)}</span>
      </span>
      <LoginStatus login={login} />
      <span className="x-time right">{login.lastUsedAt ? formatTime(login.lastUsedAt) : "还没用过"}</span>
      <Menu.Root>
        <Menu.Trigger className="x-icon-button" aria-label={`@${login.username} 的操作`} disabled={!workerUp}>
          <FiMoreHorizontal />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="x-overview-select-positioner" align="end" sideOffset={4}>
            <Menu.Popup className="x-overview-select-popup x-overview-select-list">
              <Menu.Item className="x-overview-select-item" onClick={() => setDialog("cookies")}>
                更新 cookie
              </Menu.Item>
              <Menu.Item className="x-overview-select-item" onClick={() => setDialog("proxy")}>
                设置代理
              </Menu.Item>
              <Menu.Item className="x-overview-select-item x-text-danger" onClick={() => setDialog("delete")}>
                删除
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>

      <ReplaceCookiesDialog
        login={login}
        open={dialog === "cookies"}
        onOpenChange={(o) => setDialog(o ? "cookies" : null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
      <ProxyDialog
        login={login}
        open={dialog === "proxy"}
        onOpenChange={(o) => setDialog(o ? "proxy" : null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
      <DeleteLoginDialog
        login={login}
        stopsAutoCollect={stops}
        open={dialog === "delete"}
        onOpenChange={(o) => setDialog(o ? "delete" : null)}
        onDone={() => {
          setDialog(null);
          reload();
        }}
      />
    </div>
  );
}

/** 粘贴 cookie 的输入框，边输入边解析，告诉用户认出了什么、缺什么。 */
function CookieField({ text, onChange, parsed }: { text: string; onChange: (t: string) => void; parsed: XCookies | CookieParseError | null }) {
  return (
    <div className="x-field">
      <label htmlFor="x-cookie-input">cookie</label>
      <textarea
        id="x-cookie-input"
        className="x-textarea"
        rows={4}
        spellCheck={false}
        autoComplete="off"
        placeholder="auth_token=…; ct0=…"
        value={text}
        onChange={(e) => onChange(e.target.value)}
      />
      {parsed instanceof CookieParseError ? (
        text.trim() && <span className="x-field-hint x-text-danger">{parsed.message}</span>
      ) : parsed ? (
        <span className="x-field-hint x-text-ok">
          <FiCheck aria-hidden /> 认出了 auth_token 和 ct0，只上传这两项
        </span>
      ) : null}
      <details className="x-help">
        <summary>怎么拿到 cookie</summary>
        <ol>
          <li>在浏览器里登录这个号，打开 x.com。</li>
          <li>
            开发者工具 → Application（Safari 是“存储”）→ Cookies → https://x.com，复制 <code>auth_token</code> 和 <code>ct0</code>，写成{" "}
            <code>auth_token=…; ct0=…</code>。
          </li>
          <li>也可以直接粘贴 Cookie-Editor 导出的 JSON，或者 cookies.txt。</li>
          <li>之后别在这个浏览器里退出登录，退出会让这份 cookie 失效。</li>
        </ol>
      </details>
    </div>
  );
}

function useCookieInput() {
  const [text, setText] = useState("");
  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return parseXCookies(text);
    } catch (e) {
      if (e instanceof CookieParseError) return e;
      throw e;
    }
  }, [text]);
  return { text, setText, parsed, cookies: parsed instanceof CookieParseError ? null : parsed };
}

/** 对话框外壳：标题、右上角关闭、内容。 */
function DialogFrame(props: { open: boolean; onOpenChange: (open: boolean) => void; title: string; children: ReactNode }) {
  return (
    <Dialog.Root open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="x-dialog-backdrop" />
        <Dialog.Popup className="x-dialog">
          <div className="x-dialog-head">
            <Dialog.Title className="x-dialog-title">{props.title}</Dialog.Title>
            <Dialog.Close className="x-icon-button" aria-label="关闭">
              <FiX />
            </Dialog.Close>
          </div>
          {props.children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type RoleChoice = "lookup" | `self:${string}`;

function AddLoginDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; candidates: AccountSummary[]; onAdded: () => void }) {
  const { text, setText, parsed, cookies } = useCookieInput();
  const [choice, setChoice] = useState<RoleChoice>("lookup");
  const [handleText, setHandleText] = useState("");
  const proxyInput = useProxyInput();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次打开都从头开始，不留上一次粘贴的 cookie。
  useEffect(() => {
    if (!props.open) return;
    setText("");
    setHandleText("");
    proxyInput.setText("");
    setChoice("lookup");
    setError(null);
  }, [props.open, setText, proxyInput.setText]);

  const target = choice === "lookup" ? undefined : props.candidates.find((a) => a.id === choice.slice("self:".length));
  // 查资料的小号由用户说明 cookie 属于谁（twscrape 查不了，见 src/shared/collector.ts 的 addLoginBodySchema）。
  const handle = normalizeHandle(handleText);
  const handleCheck = handleSchema.safeParse(handle);
  const proxy = proxyInput.value;
  const body: AddLoginBody | null =
    !cookies || proxy === undefined
      ? null
      : choice === "lookup"
        ? handleCheck.success
          ? { kind: "lookup", username: handle, cookies, proxy }
          : null
        : { kind: "self", accountId: choice.slice("self:".length), cookies, proxy };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      await sendJson<CollectorLogin>("POST", "/collector/logins", body);
      props.onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame open={props.open} onOpenChange={props.onOpenChange} title="添加采集账号">
      <form className="x-form" onSubmit={(e) => void submit(e)}>
        <div className="x-field">
          <span className="x-field-label" id="x-role-label">
            用途
          </span>
          <RadioGroup className="x-choices" aria-labelledby="x-role-label" value={choice} onValueChange={(v) => setChoice(v as RoleChoice)}>
            <Choice value="lookup" title="查资料（小号）" description="只用来查名字和头像。用一个出了问题也不心疼的号。" />
            {props.candidates.map((a) => (
              <Choice
                key={a.id}
                value={`self:${a.id}`}
                title={`采集 @${a.username} 自己的列表`}
                description={`粘贴 @${a.username} 本人的 cookie，只拉它自己的关注者和正在关注列表。`}
              />
            ))}
          </RadioGroup>
        </div>
        {target && (
          <Notice tone="warn" title={`@${target.username} 会经过非官方接口`}>
            twscrape 发出的请求和网页版一样，但仍然有被限制的风险。添加后自动采集还是关着的，要在上面单独打开。
          </Notice>
        )}
        {choice === "lookup" && (
          <div className="x-field">
            <label htmlFor="x-handle-input">这份 cookie 是哪个号的</label>
            <input
              id="x-handle-input"
              className="x-input"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              placeholder="@handle"
              value={handleText}
              onChange={(e) => setHandleText(e.target.value)}
            />
            {handleText.trim() && !handleCheck.success && <span className="x-field-hint x-text-danger">{handleCheck.error.issues[0]?.message}</span>}
            <span className="x-field-hint muted">没法从 cookie 看出是谁，填错了也发现不了，请确认和 cookie 是同一个号。</span>
          </div>
        )}
        <CookieField text={text} onChange={setText} parsed={parsed} />
        <ProxyField input={proxyInput} optional />
        {error && <p className="x-form-error">{error}</p>}
        <div className="x-dialog-actions">
          <button type="submit" className="x-solid-button" disabled={!body || busy}>
            {busy ? "正在添加…" : "添加"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

function Choice({ value, title, description }: { value: string; title: string; description: string }) {
  return (
    <label className="x-choice">
      <Radio.Root value={value} className="x-radio">
        <Radio.Indicator className="x-radio-dot" />
      </Radio.Root>
      <span>
        <strong>{title}</strong>
        <span className="muted">{description}</span>
      </span>
    </label>
  );
}

/**
 * 代理输入：空着就是不走代理（null）；格式不对时 value 为 undefined（不能提交）。
 * 完整的代理只发给 worker 存着，之后页面上只看得到遮住密码的版本，所以改代理时要整个重填。
 */
function useProxyInput() {
  const [text, setText] = useState("");
  const normalized = normalizeProxy(text);
  const check = proxySchema.safeParse(normalized);
  const value: string | null | undefined = normalized === "" ? null : check.success ? normalized : undefined;
  return { text, setText, value, error: normalized !== "" && !check.success ? check.error.issues[0]?.message : undefined };
}

function ProxyField({ input, optional }: { input: ReturnType<typeof useProxyInput>; optional?: boolean }) {
  return (
    <div className="x-field">
      <label htmlFor="x-proxy-input">{optional ? "代理（可选）" : "代理"}</label>
      <input
        id="x-proxy-input"
        className="x-input x-mono"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        placeholder="socks5://127.0.0.1:1080 或 http://用户名:密码@主机:端口"
        value={input.text}
        onChange={(e) => input.setText(e.target.value)}
      />
      {input.error ? (
        <span className="x-field-hint x-text-danger">{input.error}</span>
      ) : (
        <span className="x-field-hint muted">
          这个号的所有请求都走这个代理，保存前试连的那一次也是；空着就从本机网络发出。支持 http、https、socks5，密码里的特殊字符按 URL 编码。
        </span>
      )}
    </div>
  );
}

function ProxyDialog(props: { login: CollectorLogin; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const input = useProxyInput();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    input.setText("");
    setError(null);
  }, [props.open, input.setText]);

  const save = async (proxy: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson("PUT", `/collector/logins/${props.login.userId}/proxy`, { proxy } satisfies SetProxyBody);
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame open={props.open} onOpenChange={props.onOpenChange} title={`@${props.login.username} 的代理`}>
      <form
        className="x-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (typeof input.value === "string") void save(input.value);
        }}
      >
        <p className="muted">
          {props.login.proxy ? (
            <>
              现在用的是 <code>{props.login.proxy}</code>。密码不会显示出来，要换就整个重填。
            </>
          ) : (
            "现在不走代理，请求从本机网络发出。"
          )}
          保存前会经新代理请求一次 X，通了才保存。
        </p>
        <ProxyField input={input} />
        {error && <p className="x-form-error">{error}</p>}
        <div className="x-dialog-actions">
          {props.login.proxy && (
            <button type="button" className="x-outline-button" disabled={busy} onClick={() => void save(null)}>
              不用代理
            </button>
          )}
          <button type="submit" className="x-solid-button" disabled={typeof input.value !== "string" || busy}>
            {busy ? "正在试连…" : "保存"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

function ReplaceCookiesDialog(props: { login: CollectorLogin; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const { text, setText, parsed, cookies } = useCookieInput();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setText("");
    setError(null);
  }, [props.open, setText]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!cookies) return;
    setBusy(true);
    setError(null);
    try {
      await sendJson("PUT", `/collector/logins/${props.login.userId}/cookies`, { cookies } satisfies ReplaceCookiesBody);
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame open={props.open} onOpenChange={props.onOpenChange} title={`更新 @${props.login.username} 的 cookie`}>
      <form className="x-form" onSubmit={(e) => void submit(e)}>
        <p className="muted">粘贴 @{props.login.username} 这个号的新 cookie。没法核实 cookie 属于谁，别换成别的号。</p>
        <CookieField text={text} onChange={setText} parsed={parsed} />
        {error && <p className="x-form-error">{error}</p>}
        <div className="x-dialog-actions">
          <button type="submit" className="x-solid-button" disabled={!cookies || busy}>
            {busy ? "正在更新…" : "更新"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

function DeleteLoginDialog(props: {
  login: CollectorLogin;
  stopsAutoCollect: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (props.open) setError(null);
  }, [props.open]);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendJson("DELETE", `/collector/logins/${props.login.userId}`);
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog.Root open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="x-dialog-backdrop" />
        <AlertDialog.Popup className="x-dialog x-dialog-small">
          <AlertDialog.Title className="x-dialog-title">删除 @{props.login.username}？</AlertDialog.Title>
          <AlertDialog.Description className="muted">
            采集服务里保存的 cookie 会一起删掉。{props.stopsAutoCollect && "这个账号的自动采集也会关闭。"}已经采集到的数据不受影响。
          </AlertDialog.Description>
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <AlertDialog.Close className="x-outline-button">取消</AlertDialog.Close>
            <button type="button" className="x-solid-button x-danger-button" disabled={busy} onClick={() => void remove()}>
              删除
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function Notice({ tone, title, children }: { tone: "warn" | "danger"; title: string; children: ReactNode }) {
  return (
    <div className={`x-notice is-${tone}`} role={tone === "danger" ? "alert" : "note"}>
      <FiAlertTriangle aria-hidden />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
    </div>
  );
}
