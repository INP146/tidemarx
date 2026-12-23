import { type FormEvent, useEffect, useState } from "react";
import { FiExternalLink } from "react-icons/fi";
import type { AccountSummary } from "../../shared/api";
import { type AccountPreview, type AutoCollectBody, DEFAULT_POST_GROUP, handleSchema, normalizeHandle, type PostCollectBody } from "../../shared/collector";
import { errorMessage, sendJson } from "../api";
import { Checkbox, xUserUrl } from "../components";
import { formatCount, formatTime } from "../format";
import { DialogFrame, Notice } from "../pages/settings/parts";
import { ProfileBio, ProfileMarks, UserAvatar } from "../profiles";

/** 刚添加的账号打开关注采集时用的设置，和采集设置里没设过的一样。 */
const DEFAULT_SCHEDULE = { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false } as const;

/**
 * 追踪一个账号，两条路（见 docs/architecture.md“开始追踪一个账号”）：
 * - 按 handle：先找出这个人给用户看（本地有资料就用本地的，没有才用小号查 X），确认是要找的号再追踪（确认时不再请求 X）。
 *   确认时勾选要存哪几类，都不预先勾上；不勾也行，之后在它的采集设置里打开。
 * - 导入归档：自己的号。归档里写着是谁的号，所以已经在追踪的账号的新归档也从这里导入。
 */
export function TrackAccountDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (account: AccountSummary) => void;
  importing: boolean;
  onImport: () => void;
}) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<AccountPreview | null>(null);
  const [wanted, setWanted] = useState({ follows: false, posts: false });
  /** 已经开始追踪、但有的没能打开时，留在这里说明原因。 */
  const [added, setAdded] = useState<{ account: AccountSummary; failed: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setText("");
    setPreview(null);
    setWanted({ follows: false, posts: false });
    setAdded(null);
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
    void run(async () => {
      const account = await sendJson<AccountSummary>("POST", "/collector/accounts", { userId: p.profile.userId });
      const base = `/collector/accounts/${account.id}`;
      const failed: string[] = [];
      const enable = (label: string, action: Promise<unknown>) => action.catch((e: unknown) => failed.push(`${label}：${errorMessage(e)}`));
      if (wanted.follows) await enable("关注", sendJson("PUT", `${base}/auto`, DEFAULT_SCHEDULE satisfies AutoCollectBody));
      if (wanted.posts) await enable("帖子", sendJson("PUT", `${base}/posts`, { groupId: DEFAULT_POST_GROUP, via: "alt", originals: true, replies: true, reposts: true, media: true } satisfies PostCollectBody));
      if (failed.length > 0) setAdded({ account, failed });
      else props.onAdded(account);
    });

  return (
    <DialogFrame open={props.open} onOpenChange={(open) => (added ? props.onAdded(added.account) : props.onOpenChange(open))} title="追踪一个账号">
      {added ? (
        <div className="x-form">
          <Notice tone="warn" title={`已经在追踪 @${added.account.username}，但有的没能打开`}>
            {added.failed.join("；")}。之后可以在它的采集设置里打开。
          </Notice>
          <div className="x-dialog-actions">
            <button type="button" className="x-solid-button" onClick={() => props.onAdded(added.account)}>
              知道了
            </button>
          </div>
        </div>
      ) : !preview ? (
        <div className="x-form">
          <form className="x-form" onSubmit={lookUp}>
            <div className="x-field">
              <label htmlFor="x-track-handle">按 handle 添加</label>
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
                任何公开账号都行。先找出这个账号，确认是你要找的再追踪；本地见过它就直接显示，没见过才用小号去 X 上查。
              </span>
            </div>
            {error && <p className="x-form-error">{error}</p>}
            <div className="x-dialog-actions">
              <button type="submit" className="x-solid-button" disabled={!check.success || busy}>
                {busy ? "正在查找…" : "查找"}
              </button>
            </div>
          </form>
          <div className="x-track-or" role="separator">
            或者
          </div>
          <div className="x-track-archive">
            <div className="x-field">
              <strong>导入归档</strong>
              <span className="x-field-hint muted">
                不想让任何号经过非官方接口，或者锁推的号不愿让它自己的号去采集时用。X 上“设置 → 你的账号 → 下载数据归档”拿到的 zip，一两天后能下载。已经在追踪的账号，新归档也从这里导入，和上一次快照比对。
                只在浏览器里读出关注者和关注的 ID 列表上传，私信等内容不离开浏览器。
              </span>
            </div>
            <button
              type="button"
              className="x-outline-button"
              disabled={props.importing}
              onClick={() => {
                props.onOpenChange(false);
                props.onImport();
              }}
            >
              {props.importing ? "导入中…" : "选择 zip"}
            </button>
          </div>
        </div>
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
              在“账号”里能找到它。
            </Notice>
          ) : preview.profile.protected ? (
            <Notice tone="warn" title="这是锁推账号">
              小号看不到它的列表和帖子。追踪后要添加它自己的 cookie，并在它的“采集设置”里改成用它自己的号；也可以只导入它的归档。
            </Notice>
          ) : (
            <fieldset className="x-track-kinds">
              <legend>用小号存哪些（之后可以在它的采集设置里改）</legend>
              <Checkbox
                id="follows"
                label="关注"
                hint="谁关注、取关了 Ta，Ta 关注、取关了谁。马上试跑一次，在它的采集设置里确认结果后才开始。"
                checked={wanted.follows}
                onChange={(follows) => setWanted((w) => ({ ...w, follows }))}
              />
              <Checkbox id="posts" label="帖子" hint="放进默认分组：马上开始存最近约 100 条，以后轮流存新的。" checked={wanted.posts} onChange={(posts) => setWanted((w) => ({ ...w, posts }))} />
            </fieldset>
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
            <span className="num">{formatCount(preview.friendsCount)}</span> 关注 · <span className="num">{formatCount(preview.followersCount)}</span> 关注者
          </div>
        )}
      </div>
    </div>
  );
}
