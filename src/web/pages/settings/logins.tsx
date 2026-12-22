import { Menu } from "@base-ui/react/menu";
import { useState } from "react";
import { FiMoreHorizontal } from "react-icons/fi";
import type { AccountSummary } from "../../../shared/api";
import type { AutoCollect, CollectorLogin, CollectorRole } from "../../../shared/collector";
import { AccountAvatar, AccountName } from "../../profiles";
import { formatTime } from "../../format";
import { ProxyDialog, ReplaceCookiesDialog, DeleteLoginDialog } from "./loginDialogs";

function roleLabel(role: CollectorRole, accounts: AccountSummary[]) {
  if (role.kind === "alt") return "小号";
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

export function LoginRow(props: { login: CollectorLogin; accounts: AccountSummary[]; autoCollect: AutoCollect[]; workerUp: boolean; reload: () => void }) {
  const { login, accounts, workerUp, reload } = props;
  const [dialog, setDialog] = useState<"cookies" | "proxy" | "delete" | null>(null);
  const name = login.displayName || login.username;
  // 删掉被追踪账号自己的采集账号，而它正用这个号采集时，它的自动采集也会停。
  const stops =
    login.role.kind === "self" &&
    props.autoCollect.some((a) => a.accountId === (login.role as { accountId: string }).accountId && a.via === "self" && a.phase.kind !== "off");

  return (
    <div className="x-login-row">
      <AccountAvatar userId={login.userId} name={name} />
      <div className="x-login-copy">
        <div className="x-login-name">
          <AccountName userId={login.userId} name={name} />
          <span className="muted">@{login.username}</span>
        </div>
        <div className="x-login-tags">
          <span className={login.role.kind === "self" ? "x-badge is-on" : "x-badge"}>{roleLabel(login.role, accounts)}</span>
          <LoginStatus login={login} />
        </div>
        <div className="x-login-meta">
          <span className="x-login-proxy" title={login.proxy ?? undefined}>
            {login.proxy ? `代理 ${login.proxy}` : "不走代理"}
          </span>
          <span>{login.lastUsedAt ? `最近使用 ${formatTime(login.lastUsedAt)}` : "还没用过"}</span>
        </div>
      </div>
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
