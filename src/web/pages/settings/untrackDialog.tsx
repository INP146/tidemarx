import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useEffect, useState } from "react";
import type { AccountSummary } from "../../../shared/api";
import type { TrackingBody } from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";

/**
 * 停止追踪一个账号。什么数据都还没有的（加错了 handle）直接删掉；有的只是不再采集，数据留着，在“账号”页能恢复。
 */
export function UntrackDialog(props: { account: AccountSummary; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const empty = props.account.snapshots === 0 && props.account.posts.stored === 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (props.open) setError(null);
  }, [props.open]);

  const untrack = async () => {
    setBusy(true);
    setError(null);
    try {
      const url = `/collector/accounts/${props.account.id}`;
      await (empty ? sendJson("DELETE", url) : sendJson("PUT", `${url}/tracking`, { tracking: false } satisfies TrackingBody));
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
          <AlertDialog.Title className="x-dialog-title">停止追踪 @{props.account.username}？</AlertDialog.Title>
          <AlertDialog.Description className="muted">
            {empty
              ? "它还没有存下任何数据，会直接删掉，自动采集设置和采集记录一起清掉。以后想追踪可以再添加。"
              : "自动采集会关掉，已经存下的快照、变化和帖子都留着，照样能看。以后可以在“账号”里恢复追踪；导入它的新归档也会恢复。"}
          </AlertDialog.Description>
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <AlertDialog.Close className="x-outline-button">取消</AlertDialog.Close>
            <button type="button" className="x-solid-button x-danger-button" disabled={busy} onClick={() => void untrack()}>
              停止追踪
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
