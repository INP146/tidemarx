import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu } from "@base-ui/react/menu";
import { type FormEvent, useEffect, useState } from "react";
import { FiMoreHorizontal, FiPlus } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import {
  type AssignPostGroupBody,
  type AssignPostGroupResult,
  type CollectorOverview,
  DEFAULT_POST_GROUP,
  POST_GROUP_INTERVALS,
  type PostGroup,
  type PostGroupBody,
  postGroupBodySchema,
} from "../../../shared/collector";
import { sendJson } from "../../api";
import { useAction } from "../../collect/schedule";
import { Checkbox, Empty } from "../../components";
import { formatCount } from "../../format";
import { ChoiceSelect, DialogFrame, Notice, SettingList, SettingRow } from "./parts";

/** 帖子的同步分组：组里的账号轮流同步，这里设多久一轮、哪些账号在哪一组。见 docs/posts.md「同步分组」。 */
export function PostGroupsSetting({ accounts, overview, reload }: { accounts: AccountSummary[]; overview: CollectorOverview; reload: () => void }) {
  const [creating, setCreating] = useState(false);
  const tracked = accounts.filter((a) => a.stoppedAt === null);
  return (
    <SettingRow
      title="帖子同步分组"
      description="组里的账号轮流同步帖子，想更勤就放进周期短的分组；不在分组里的不同步。"
      details={
        <>
          <p>组里的账号匀着轮流，每个账号每一轮同步一次：6 小时一轮、12 个账号，就是约每 30 分钟同步一个。</p>
          <p>每个账号最多在一个分组里。点一个分组，选择哪些账号在里面。</p>
          <p>周期越短、账号越多，小号发的请求越多。</p>
        </>
      }
      control={
        <button type="button" className="x-outline-button" onClick={() => setCreating(true)}>
          <FiPlus />
          新建
        </button>
      }
    >
      <SettingList>
        {overview.postGroups.map((g) => (
          <GroupRow key={g.id} group={g} accounts={tracked} overview={overview} reload={reload} />
        ))}
      </SettingList>
      <GroupDialog open={creating} onOpenChange={setCreating} reload={reload} />
    </SettingRow>
  );
}

function GroupRow({ group, accounts, overview, reload }: { group: PostGroup; accounts: AccountSummary[]; overview: CollectorOverview; reload: () => void }) {
  const [dialog, setDialog] = useState<"accounts" | "edit" | "delete" | null>(null);
  const toggle = (which: NonNullable<typeof dialog>) => (open: boolean) => setDialog(open ? which : null);
  return (
    <div className="x-group-row">
      <button type="button" className="x-group-open" title="选择账号" onClick={() => setDialog("accounts")}>
        <strong>{group.name}</strong>
        <span className="muted num">
          {group.intervalHours} 小时一轮 · {formatCount(group.accounts)} 个账号
          {group.accounts > 1 && `，约每 ${gapText(group)}同步一个`}
        </span>
        {group.neverSynced > 0 && <span className="muted num">{formatCount(group.neverSynced)} 个等着第一次同步</span>}
        {group.overdueHours !== null && (
          <span className="x-text-danger num">忙不过来：最久的已经 {formatCount(group.overdueHours)} 小时没同步。可以加长周期，或者减少账号；服务刚停过一阵的话，等它轮完就好。</span>
        )}
      </button>
      <Menu.Root>
        <Menu.Trigger className="x-icon-button" aria-label={`分组“${group.name}”的操作`}>
          <FiMoreHorizontal />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="x-overview-select-positioner" align="end" sideOffset={4}>
            <Menu.Popup className="x-overview-select-popup x-overview-select-list">
              <Menu.Item className="x-overview-select-item" onClick={() => setDialog("accounts")}>
                选择账号
              </Menu.Item>
              <Menu.Item className="x-overview-select-item" onClick={() => setDialog("edit")}>
                修改名字和周期
              </Menu.Item>
              {group.id !== DEFAULT_POST_GROUP && (
                <Menu.Item className="x-overview-select-item x-text-danger" onClick={() => setDialog("delete")}>
                  删除
                </Menu.Item>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <GroupAccountsDialog group={group} accounts={accounts} overview={overview} open={dialog === "accounts"} onOpenChange={toggle("accounts")} reload={reload} />
      <GroupDialog group={group} open={dialog === "edit"} onOpenChange={toggle("edit")} reload={reload} />
      <DeleteGroupDialog group={group} open={dialog === "delete"} onOpenChange={toggle("delete")} reload={reload} />
    </div>
  );
}

/** 隔多久同步一个账号：周期 ÷ 账号数。 */
function gapText({ intervalHours, accounts }: PostGroup): string {
  const minutes = Math.max(1, Math.round((intervalHours * 60) / accounts));
  return minutes < 90 ? `${minutes} 分钟` : `${Math.round(minutes / 6) / 10} 小时`;
}

const INTERVAL_ITEMS = POST_GROUP_INTERVALS.map((h) => ({ value: h, label: `${h} 小时一轮` }));

/** 新建（没有 group），或者改名字和周期。 */
function GroupDialog({ group, open, onOpenChange, reload }: { group?: PostGroup; open: boolean; onOpenChange: (open: boolean) => void; reload: () => void }) {
  const [name, setName] = useState("");
  const [intervalHours, setIntervalHours] = useState<PostGroup["intervalHours"]>(6);
  const { busy, error, run } = useAction(() => {
    onOpenChange(false);
    reload();
  });
  // 只在打开时填上现在的值，开着的时候列表刷新了也不改掉正在输入的。
  useEffect(() => {
    if (!open) return;
    setName(group?.name ?? "");
    setIntervalHours(group?.intervalHours ?? 1);
  }, [open]);
  const body = postGroupBodySchema.safeParse({ name, intervalHours });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!body.success) return;
    const data: PostGroupBody = body.data;
    run(() => (group ? sendJson("PUT", `/collector/post-groups/${group.id}`, data) : sendJson("POST", "/collector/post-groups", data)));
  };
  return (
    <DialogFrame open={open} onOpenChange={onOpenChange} title={group ? "修改分组" : "新建分组"}>
      <form className="x-form" onSubmit={submit}>
        <div className="x-field">
          <label htmlFor="x-group-name">名字</label>
          <input id="x-group-name" className="x-input" autoComplete="off" maxLength={20} placeholder="比如：常看的" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="x-field">
          <span className="x-field-label">周期</span>
          <ChoiceSelect label="周期" items={INTERVAL_ITEMS} value={intervalHours} disabled={busy} onChange={setIntervalHours} />
          <span className="x-field-hint muted">组里的账号匀着轮流，每个账号每一轮同步一次。越短，小号发的请求越多。</span>
        </div>
        {error && <p className="x-form-error">{error}</p>}
        <div className="x-dialog-actions">
          <button type="submit" className="x-solid-button" disabled={!body.success || busy}>
            {group ? "保存" : "新建"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}

function DeleteGroupDialog({ group, open, onOpenChange, reload }: { group: PostGroup; open: boolean; onOpenChange: (open: boolean) => void; reload: () => void }) {
  const { busy, error, run } = useAction(() => {
    onOpenChange(false);
    reload();
  });
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="x-dialog-backdrop" />
        <AlertDialog.Popup className="x-dialog x-dialog-small">
          <AlertDialog.Title className="x-dialog-title">删除分组“{group.name}”？</AlertDialog.Title>
          <AlertDialog.Description className="muted">
            {group.accounts > 0 ? `里面的 ${group.accounts} 个账号回到默认分组，继续同步。` : "里面没有账号。"}已经存下的帖子不受影响。
          </AlertDialog.Description>
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <AlertDialog.Close className="x-outline-button">取消</AlertDialog.Close>
            <button type="button" className="x-solid-button x-danger-button" disabled={busy} onClick={() => run(() => sendJson("DELETE", `/collector/post-groups/${group.id}`))}>
              删除
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** 移出的账号去哪：回默认分组，或者不再同步。 */
const REMOVED_ITEMS = [
  { value: "default", label: "回到默认分组" },
  { value: "off", label: "不再同步" },
] as const;
type RemovedTo = (typeof REMOVED_ITEMS)[number]["value"];

/** 勾选哪些账号在这个分组里：勾上的放进来（原来在别的分组的换过来），去掉的移出。 */
function GroupAccountsDialog(props: { group: PostGroup; accounts: AccountSummary[]; overview: CollectorOverview; open: boolean; onOpenChange: (open: boolean) => void; reload: () => void }) {
  const { group, accounts, overview, open, onOpenChange, reload } = props;
  const isDefault = group.id === DEFAULT_POST_GROUP;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [removedTo, setRemovedTo] = useState<RemovedTo>("default");
  const [failed, setFailed] = useState<AssignPostGroupResult["failed"]>([]);
  const { busy, error, run } = useAction(reload);

  const groupOf = new Map(overview.posts.map((p) => [p.accountId, p.groupId]));
  const inGroup = (id: string) => groupOf.get(id) === group.id;
  // 只在打开时按现在的分组勾上，开着的时候刷新了也不改掉正在选的。
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setChosen(new Set(accounts.filter((a) => inGroup(a.id)).map((a) => a.id)));
    setRemovedTo("default");
    setFailed([]);
  }, [open]);

  const words = query.trim().replace(/^@/, "").toLowerCase();
  const shown = accounts.filter((a) => `${a.username} ${a.displayName}`.toLowerCase().includes(words));
  const allShown = shown.length > 0 && shown.every((a) => chosen.has(a.id));
  const choose = (ids: string[], on: boolean) =>
    setChosen((before) => {
      const next = new Set(before);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  const added = accounts.filter((a) => chosen.has(a.id) && !inGroup(a.id)).map((a) => a.id);
  const removed = accounts.filter((a) => !chosen.has(a.id) && inGroup(a.id)).map((a) => a.id);
  const whereIs = (id: string) => {
    const g = overview.postGroups.find((x) => x.id === groupOf.get(id));
    return g ? (g.id === group.id ? "在这个分组" : `现在在“${g.name}”`) : "没有同步";
  };

  const save = () =>
    run(async () => {
      const assign = (accountIds: string[], groupId: number | null) =>
        accountIds.length > 0
          ? sendJson<AssignPostGroupResult>("POST", "/collector/post-groups/assign", { accountIds, groupId } satisfies AssignPostGroupBody)
          : { failed: [] };
      const out = await assign(removed, isDefault || removedTo === "off" ? null : DEFAULT_POST_GROUP);
      const put = await assign(added, group.id);
      const all = [...out.failed, ...put.failed];
      setFailed(all);
      // 没成功的留在这里说明原因，勾也去掉；其余的已经生效。
      if (all.length === 0) onOpenChange(false);
      else choose(put.failed.map((f) => f.accountId), false);
    });

  return (
    <DialogFrame open={open} onOpenChange={onOpenChange} title={`“${group.name}”里的账号`}>
      {accounts.length === 0 ? (
        <Empty>还没有在追踪的账号。</Empty>
      ) : (
        <div className="x-form">
          {failed.length > 0 && (
            <Notice tone="warn" title={`${failed.length} 个账号没有成功，其余的已经生效`}>
              {failureText(failed, accounts)}
            </Notice>
          )}
          <input className="x-input" type="search" aria-label="按名字或 handle 找账号" placeholder="按名字或 handle 找" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="x-group-accounts">
            {shown.length === 0 ? (
              <Empty>没有匹配的账号。</Empty>
            ) : (
              <>
                <Checkbox id="all" label={words ? `选中找到的 ${shown.length} 个` : `全选（${shown.length} 个）`} checked={allShown} disabled={busy} onChange={(on) => choose(shown.map((a) => a.id), on)} />
                {shown.map((a) => (
                  <Checkbox
                    key={a.id}
                    id={a.id}
                    label={a.displayName || a.username}
                    hint={`@${a.username} · ${whereIs(a.id)}`}
                    checked={chosen.has(a.id)}
                    disabled={busy}
                    onChange={(on) => choose([a.id], on)}
                  />
                ))}
              </>
            )}
          </div>
          {removed.length > 0 &&
            (isDefault ? (
              <p className="muted">移出的 {removed.length} 个不再同步帖子，已经存下的留着。</p>
            ) : (
              <div className="x-field">
                <span className="x-field-label">移出的 {removed.length} 个</span>
                <ChoiceSelect label="移出的账号" items={[...REMOVED_ITEMS]} value={removedTo} disabled={busy} onChange={setRemovedTo} />
              </div>
            ))}
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <button type="button" className="x-solid-button" disabled={busy || added.length + removed.length === 0} onClick={save}>
              {busy ? "正在保存…" : changeText(added.length, removed.length)}
            </button>
          </div>
        </div>
      )}
    </DialogFrame>
  );
}

const changeText = (added: number, removed: number) =>
  added + removed === 0 ? "保存" : [added > 0 && `放进 ${added} 个`, removed > 0 && `移出 ${removed} 个`].filter(Boolean).join("，");

/** 同样的原因合在一起说。 */
function failureText(failed: AssignPostGroupResult["failed"], accounts: AccountSummary[]): string {
  const byReason = new Map<string, typeof failed>();
  for (const f of failed) byReason.set(f.message, [...(byReason.get(f.message) ?? []), f]);
  return [...byReason]
    .map(([message, items]) => {
      const names = items.slice(0, 5).map((f) => `@${accounts.find((a) => a.id === f.accountId)?.username ?? f.accountId}`);
      return `${names.join("、")}${items.length > names.length ? ` 等 ${items.length} 个` : ""}：${message}`;
    })
    .join("；");
}
