import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useEffect, useState } from "react";
import type { AccountSummary } from "../../../shared/api";
import { errorMessage, sendJson } from "../../api";

/** 不再追踪一个还没有快照的账号（加错了 handle 时用）。有快照的账号后端会拒绝，免得误删数据。 */
export function DeleteAccountDialog(props: { account: AccountSummary; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (props.open) setError(null);
  }, [props.open]);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendJson("DELETE", `/collector/accounts/${props.account.id}`);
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
          <AlertDialog.Title className="x-dialog-title">不再追踪 @{props.account.username}？</AlertDialog.Title>
          <AlertDialog.Description className="muted">它还没有快照，删掉后自动采集设置和采集记录一起清掉。以后想追踪可以再添加。</AlertDialog.Description>
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <AlertDialog.Close className="x-outline-button">取消</AlertDialog.Close>
            <button type="button" className="x-solid-button x-danger-button" disabled={busy} onClick={() => void remove()}>
              不再追踪
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
