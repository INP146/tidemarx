import { AlertDialog } from "@base-ui/react/alert-dialog";
import { type FormEvent, useEffect, useState } from "react";
import { FiExternalLink } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import { type AccountPreview, handleSchema, normalizeHandle } from "../../../shared/collector";
import { errorMessage, sendJson } from "../../api";
import { xUserUrl } from "../../components";
import { formatCount, formatTime } from "../../format";
import { ProfileBio, ProfileMarks, UserAvatar } from "../../profiles";
import { DialogFrame, Notice } from "./parts";

/**
 * 按 handle 开始追踪一个账号，分两步：先找出这个人给用户看（本地有资料就用本地的，没有才用小号查 X），
 * 确认是要找的号再追踪（确认时不再请求 X）。追踪后在“自动采集”里打开，第一次采集就是起点。
 */
export function AddAccountDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; onAdded: (account: AccountSummary) => void }) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<AccountPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setText("");
    setPreview(null);
    setError(null);
  }, [props.open]);

  const handle = normalizeHandle(text);
  const check = handleSchema.safeParse(handle);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const find = (username: string, fromX: boolean) =>
    void run(async () => setPreview(await sendJson<AccountPreview>("POST", "/collector/accounts/preview", { username, fromX })));
  const lookUp = (e: FormEvent) => {
    e.preventDefault();
    if (check.success) find(handle, false);
  };
  const track = (p: AccountPreview) =>
    void run(async () => props.onAdded(await sendJson<AccountSummary>("POST", "/collector/accounts", { userId: p.profile.userId })));

  return (
    <DialogFrame open={props.open} onOpenChange={props.onOpenChange} title="追踪一个账号">
      {!preview ? (
        <form className="x-form" onSubmit={lookUp}>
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
            <span className="x-field-hint muted">先找出这个账号，确认是你要找的再追踪。本地见过它就直接显示，没见过才用小号去 X 上查。</span>
          </div>
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <button type="submit" className="x-solid-button" disabled={!check.success || busy}>
              {busy ? "正在查找…" : "查找"}
            </button>
          </div>
        </form>
      ) : (
        <div className="x-form">
          <PreviewCard preview={preview} />
          {preview.source === "local" && (
            <p className="muted">
              这是本地存着的资料{preview.profile.seenAt ? `（${formatTime(preview.profile.seenAt)} 看到的）` : ""}，handle 可能已经换了主人。
              <button type="button" className="x-link-button" disabled={busy} onClick={() => find(preview.profile.username!, true)}>
                {busy ? "正在查…" : "从 X 重新查"}
              </button>
            </p>
          )}
          {preview.tracked ? (
            <Notice tone="warn" title={`@${preview.profile.username} 已经在追踪了`}>
              在“自动采集”里能找到它。
            </Notice>
          ) : preview.profile.protected ? (
            <Notice tone="warn" title="这是锁推账号">
              小号看不到它的列表。追踪后要添加它自己的 cookie，并在“自动采集”里改成用它自己的号；也可以只导入它的归档。
            </Notice>
          ) : (
            <p className="muted">追踪后在“自动采集”里打开，第一次采集就是追踪的起点；也可以导入它的归档作为起点。</p>
          )}
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <button type="button" className="x-outline-button" disabled={busy} onClick={() => setPreview(null)}>
              换一个
            </button>
            <button type="button" className="x-solid-button" disabled={busy || preview.tracked} onClick={() => track(preview)}>
              {busy ? "正在添加…" : "追踪"}
            </button>
          </div>
        </div>
      )}
    </DialogFrame>
  );
}

function PreviewCard({ preview }: { preview: AccountPreview }) {
  const { profile } = preview;
  return (
    <div className="x-user-cell x-track-preview">
      <UserAvatar profile={profile} size={48} />
      <div className="x-user-cell-body">
        <div className="x-user-cell-top">
          <div className="x-user-cell-names">
            <span className="x-user-cell-name">
              <strong>{profile.displayName || profile.username}</strong>
              <ProfileMarks profile={profile} />
            </span>
            <div className="x-user-cell-sub">
              <span className="x-user-cell-handle">@{profile.username}</span>
            </div>
          </div>
          <div className="x-user-cell-aside">
            <a className="x-ext" href={xUserUrl(profile.userId)} target="_blank" rel="noreferrer" title="在 X 上打开" aria-label="在 X 上打开">
              <FiExternalLink />
            </a>
          </div>
        </div>
        {profile.description && <ProfileBio profile={profile} />}
        {preview.followersCount !== null && preview.friendsCount !== null && (
          <div className="x-user-cell-meta">
            <span className="num">{formatCount(preview.friendsCount)}</span> 正在关注 · <span className="num">{formatCount(preview.followersCount)}</span> 关注者
          </div>
        )}
      </div>
    </div>
  );
}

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
