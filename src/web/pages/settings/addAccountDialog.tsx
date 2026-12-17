import { type FormEvent, useEffect, useState } from "react";
import type { AccountSummary } from "../../../shared/api";
import { handleSchema, normalizeHandle } from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { DialogFrame } from "./parts";

/** 按 handle 开始追踪一个公开账号：用小号查出它是谁，之后在“自动采集”里打开，第一次采集作为起点。 */
export function AddAccountDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; onAdded: (account: AccountSummary) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setText("");
    setError(null);
  }, [props.open]);

  const handle = normalizeHandle(text);
  const check = handleSchema.safeParse(handle);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!check.success) return;
    setBusy(true);
    setError(null);
    try {
      props.onAdded(await sendJson<AccountSummary>("POST", "/collector/accounts", { username: handle }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame open={props.open} onOpenChange={props.onOpenChange} title="追踪一个账号">
      <form className="x-form" onSubmit={(e) => void submit(e)}>
        <div className="x-field">
          <label htmlFor="x-track-handle">账号</label>
          <input
            id="x-track-handle"
            className="x-input"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            placeholder="@handle 或 x.com 链接"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {text.trim() && !check.success && <span className="x-field-hint x-text-danger">{check.error.issues[0]?.message}</span>}
          <span className="x-field-hint muted">
            用小号查出这个账号。添加后在“自动采集”里打开，第一次采集就是追踪的起点；也可以导入它的归档作为起点。锁推账号要用它自己的号采集。
          </span>
        </div>
        {error && <p className="x-form-error">{error}</p>}
        <div className="x-dialog-actions">
          <button type="submit" className="x-solid-button" disabled={!check.success || busy}>
            {busy ? "正在查找…" : "追踪"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
