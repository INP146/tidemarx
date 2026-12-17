import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { type FormEvent, useEffect, useState } from "react";
import type { AccountSummary } from "../../../shared/api";
import { type AddLoginBody, type CollectorLogin, handleSchema, normalizeHandle } from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { CookieField, useCookieInput, DialogFrame, useProxyInput, ProxyField, Notice } from "./parts";

type RoleChoice = "lookup" | `self:${string}`;

export function AddLoginDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; candidates: AccountSummary[]; onAdded: () => void }) {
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
