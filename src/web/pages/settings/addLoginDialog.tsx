import { Combobox } from "@base-ui/react/combobox";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { type FormEvent, useEffect, useState } from "react";
import { FiCheck } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import { type AddLoginBody, type CollectorLogin, handleSchema, normalizeHandle } from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { CookieField, useCookieInput, DialogFrame, useProxyInput, ProxyField, Notice } from "./parts";

type RoleChoice = "alt" | "self";

export function AddLoginDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; candidates: AccountSummary[]; onAdded: () => void }) {
  const { text, setText, parsed, cookies } = useCookieInput();
  const [choice, setChoice] = useState<RoleChoice>("alt");
  const [target, setTarget] = useState<AccountSummary | null>(null);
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
    setChoice("alt");
    setTarget(null);
    setError(null);
  }, [props.open, setText, proxyInput.setText]);

  // 小号由用户说明 cookie 属于谁（twscrape 查不了，见 src/shared/collector.ts 的 addLoginBodySchema）。
  const handle = normalizeHandle(handleText);
  const handleCheck = handleSchema.safeParse(handle);
  const proxy = proxyInput.value;
  const body: AddLoginBody | null =
    !cookies || proxy === undefined
      ? null
      : choice === "alt"
        ? handleCheck.success
          ? { kind: "alt", username: handle, cookies, proxy }
          : null
        : target
          ? { kind: "self", accountId: target.id, cookies, proxy }
          : null;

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
            <Choice value="alt" title="小号" description="查名字和头像，拉公开账号的列表和帖子。用一个出了问题也不心疼的号。" />
            {props.candidates.length > 0 && <Choice value="self" title="被追踪账号自己的登录" description="只拉它自己的列表和帖子。只有锁推账号需要，公开账号用小号就行。" />}
          </RadioGroup>
        </div>
        {choice === "self" && (
          <div className="x-field">
            <label htmlFor="x-self-input">哪个账号</label>
            <AccountPicker accounts={props.candidates} value={target} onChange={setTarget} />
            <span className="x-field-hint muted">下面粘贴的要是这个账号本人的 cookie。已经添加过登录的不在这里。</span>
          </div>
        )}
        {choice === "self" && target && (
          <Notice tone="warn" title={`@${target.username} 会经过非官方接口`}>
            twscrape 发出的请求和网页版一样，但仍然有被限制的风险。添加后自动采集还是关着的，要在“账号”里单独打开。
          </Notice>
        )}
        {choice === "alt" && (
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

/** 一次最多列几个，再多就靠输入来找。 */
const PICKER_LIMIT = 50;

const matches = (a: AccountSummary, query: string) => `@${a.username} ${a.displayName}`.toLowerCase().includes(query.trim().toLowerCase());

/** 从被追踪的账号里选一个，按名字或 handle 找：可能有几百个，不能全摊开。 */
function AccountPicker({ accounts, value, onChange }: { accounts: AccountSummary[]; value: AccountSummary | null; onChange: (a: AccountSummary | null) => void }) {
  return (
    <Combobox.Root<AccountSummary>
      items={accounts}
      value={value}
      onValueChange={onChange}
      itemToStringLabel={(a) => `@${a.username}`}
      isItemEqualToValue={(a, b) => a.id === b.id}
      filter={matches}
      limit={PICKER_LIMIT}
      autoHighlight
    >
      <Combobox.Input id="x-self-input" className="x-input" placeholder="按名字或 handle 找" spellCheck={false} autoCapitalize="off" />
      <Combobox.Portal>
        <Combobox.Positioner className="x-overview-select-positioner" align="start" sideOffset={6}>
          <Combobox.Popup className="x-overview-select-popup x-account-picker">
            <Combobox.Empty>
              <p className="x-account-picker-empty muted">没有匹配的账号。</p>
            </Combobox.Empty>
            <Combobox.List className="x-overview-select-list">
              {(a: AccountSummary) => (
                <Combobox.Item key={a.id} value={a} className="x-overview-select-item">
                  <span className="x-account-picker-name">
                    {a.displayName || a.username} <span className="muted">@{a.username}</span>
                  </span>
                  <Combobox.ItemIndicator className="x-overview-select-indicator">
                    <FiCheck aria-hidden />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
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
