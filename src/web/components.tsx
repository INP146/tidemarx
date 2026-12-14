import type { ReactNode } from "react";
import { Link } from "wouter";
import type { RelationKind } from "../shared/snapshot";
import { CHANGE_LABEL, type ChangeRow, type ChangeType } from "./changes";
import { formatCount, formatWindow } from "./format";

export const KIND_LABEL: Record<RelationKind, string> = { follower: "Follower", following: "Following" };

/** 只有 ID 的一个人：点 ID 看他和账号之间的历史，↗ 到 X 上看资料（以后补全资料后换成名字和头像）。 */
export function UserRef({ accountId, userId }: { accountId: string; userId: string }) {
  return (
    <span className="user-ref">
      <Link className="mono link" href={`/accounts/${accountId}/users/${userId}`}>
        {userId}
      </Link>
      <a className="ext" href={`https://x.com/i/user/${userId}`} target="_blank" rel="noreferrer" title="在 X 上打开">
        ↗
      </a>
    </span>
  );
}

/** 页面顶部：标题、副标题，右侧放补充信息或操作。 */
export function PageHeader(props: { title: ReactNode; subtitle?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-main">
        <h1 className="page-title">{props.title}</h1>
        {props.subtitle && <div className="page-subtitle">{props.subtitle}</div>}
      </div>
      {props.aside && <div className="page-header-aside">{props.aside}</div>}
    </header>
  );
}

export function Panel(props: { title?: ReactNode; aside?: ReactNode; className?: string; flush?: boolean; children: ReactNode }) {
  return (
    <section className={["panel", props.flush && "panel-flush", props.className].filter(Boolean).join(" ")}>
      {(props.title || props.aside) && (
        <header className="panel-head">
          <h2 className="panel-title">{props.title}</h2>
          {props.aside && <div className="panel-aside">{props.aside}</div>}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function StatTile(props: { label: string; value: number | string; children?: ReactNode }) {
  return (
    <div className="stat-tile">
      <div className="stat-label">{props.label}</div>
      <div className="stat-value">{typeof props.value === "number" ? formatCount(props.value) : props.value}</div>
      {props.children && <div className="stat-sub">{props.children}</div>}
    </div>
  );
}

/** 本期的增减：+新关注 −取关，为 0 时变灰。 */
export function Deltas({ up, down }: { up: number; down: number }) {
  return (
    <span className="deltas">
      <span className={up ? "up" : "zero"}>+{formatCount(up)}</span>
      <span className={down ? "down" : "zero"}>−{formatCount(down)}</span>
    </span>
  );
}

export function ChangeBadge({ type }: { type: ChangeType }) {
  return <span className={`badge badge-${type}`}>{CHANGE_LABEL[type]}</span>;
}

export function Segmented<T extends string>(props: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={props.value === o.value}
          className={props.value === o.value ? "seg seg-active" : "seg"}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Pager(props: { offset: number; pageSize: number; total: number; onChange: (offset: number) => void }) {
  const { offset, pageSize, total } = props;
  if (total <= pageSize) return null;
  return (
    <div className="pager">
      <span className="muted">
        {formatCount(offset + 1)}–{formatCount(Math.min(offset + pageSize, total))} / {formatCount(total)}
      </span>
      <button type="button" className="btn btn-ghost" disabled={offset === 0} onClick={() => props.onChange(Math.max(0, offset - pageSize))}>
        上一页
      </button>
      <button type="button" className="btn btn-ghost" disabled={offset + pageSize >= total} onClick={() => props.onChange(offset + pageSize)}>
        下一页
      </button>
    </div>
  );
}

/** 变化明细表：概览里的“最近变化”和变化页共用。 */
export function ChangeTable({ rows, accountId }: { rows: readonly ChangeRow[]; accountId: string }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>变化</th>
            <th>用户 ID</th>
            <th>关系</th>
            <th className="right">发生在</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.snapshotId}/${r.kind}/${r.type}/${r.userId}`}>
              <td>
                <ChangeBadge type={r.type} />
              </td>
              <td>
                <UserRef accountId={accountId} userId={r.userId} />
              </td>
              <td className="muted">{KIND_LABEL[r.kind]}</td>
              <td className="right muted nowrap">{formatWindow(r.notBefore, r.notAfter)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Loading() {
  return <div className="state muted">加载中…</div>;
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="error-box" role="alert">
      {message}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state muted">{children}</div>;
}
