import { AlertDialog } from "@base-ui/react/alert-dialog";
import { type FormEvent, useEffect, useState } from "react";
import type { CollectorLogin, ReplaceCookiesBody, SetProxyBody } from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { CookieField, useCookieInput, DialogFrame, useProxyInput, ProxyField } from "./parts";

export function ProxyDialog(props: { login: CollectorLogin; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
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

export function ReplaceCookiesDialog(props: { login: CollectorLogin; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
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

export function DeleteLoginDialog(props: {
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
