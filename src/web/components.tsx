import type { ReactNode } from "react";
import { FiArrowLeft, FiChevronLeft, FiChevronRight, FiExternalLink } from "react-icons/fi";
import { Link, useLocation } from "wouter";
import type { RelationKind } from "../shared/snapshot";
import { CHANGE_LABEL, type ChangeRow, type ChangeType } from "./changes";
import { formatCount, formatWindow } from "./format";

export const KIND_LABEL: Record<RelationKind, string> = { follower: "Follower", following: "Following" };

export const xUserUrl = (userId: string) => `https://x.com/i/user/${userId}`;

/** 圆形头像，显示名字首字母（账号切换处用）。 */
export function Avatar({ name, size = 40 }: { name: string; size?: 32 | 40 }) {
  return (
    <span className={`x-avatar x-avatar-${size}`} aria-hidden>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** 内容区顶部吸顶的标题栏：可选的返回箭头、标题和一行补充信息，右边放操作。 */
export function Header(props: { title: ReactNode; subtitle?: ReactNode; back?: string; actions?: ReactNode }) {
  const [, navigate] = useLocation();
  return (
    <header className="x-header">
      {props.back && (
        <button type="button" className="x-icon-button" aria-label="返回" title="返回" onClick={() => navigate(props.back!)}>
          <FiArrowLeft />
        </button>
      )}
      <div className="x-header-copy">
        <h1>{props.title}</h1>
        {props.subtitle && <span>{props.subtitle}</span>}
      </div>
      {props.actions}
    </header>
  );
}

/** 指标格：左边圆形图标，右边标签、数字和一行补充。 */
export function Metric(props: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="x-metric">
      <span className="x-metric-icon">{props.icon}</span>
      <div className="x-metric-copy">
        <small>{props.label}</small>
        <strong>{typeof props.value === "number" ? formatCount(props.value) : props.value}</strong>
        {props.sub && <span className="x-metric-sub">{props.sub}</span>}
      </div>
    </div>
  );
}

/** 贴边的区块：标题一行（右边可放链接或图例），下面是内容。body 为真时内容带内边距（图表用），否则贴边（列表用）。 */
export function Section(props: { title: ReactNode; aside?: ReactNode; body?: boolean; children: ReactNode }) {
  return (
    <section className="x-section">
      <header className="x-section-head">
        <h2>{props.title}</h2>
        {props.aside && <div className="x-section-aside">{props.aside}</div>}
      </header>
      {props.body ? <div className="x-section-body">{props.children}</div> : props.children}
    </section>
  );
}

/** 一组圆角筛选按钮，前面写明筛的是什么，选中的是反色。 */
export function FilterPills<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="x-filter-group" role="group" aria-label={props.label}>
      <span className="x-filter-label" aria-hidden>
        {props.label}
      </span>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={props.value === o.value}
          className={props.value === o.value ? "x-pill is-active" : "x-pill"}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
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

/** 变化类型：带颜色的圆点和文字。 */
export function ChangeStatus({ type }: { type: ChangeType }) {
  return (
    <span className={`x-status is-${type}`}>
      <i />
      {CHANGE_LABEL[type]}
    </span>
  );
}

/** 只有 ID 的一个人：点 ID 看他和账号之间的历史，悬停时出现 ↗ 到 X 上看资料（以后补全资料后换成名字和头像）。 */
export function UserRef({ accountId, userId }: { accountId: string; userId: string }) {
  return (
    <span className="x-user-ref">
      <Link className="num" href={`/accounts/${accountId}/users/${userId}`}>
        {userId}
      </Link>
      <a className="x-ext" href={xUserUrl(userId)} target="_blank" rel="noreferrer" title="在 X 上打开" aria-label="在 X 上打开">
        <FiExternalLink />
      </a>
    </span>
  );
}

/** 变化明细表：概览里的“最近变化”和变化页共用。 */
export function ChangeList({ rows, accountId }: { rows: readonly ChangeRow[]; accountId: string }) {
  return (
    <div className="x-list">
      <div className="x-list-head x-cols-changes">
        <span>变化</span>
        <span>关系</span>
        <span>用户 ID</span>
        <span className="right">发生在</span>
      </div>
      {rows.map((r) => (
        <div key={`${r.snapshotId}/${r.kind}/${r.type}/${r.userId}`} className="x-list-row x-cols-changes">
          <ChangeStatus type={r.type} />
          <span className="muted">{KIND_LABEL[r.kind]}</span>
          <UserRef accountId={accountId} userId={r.userId} />
          <span className="x-time right">{formatWindow(r.notBefore, r.notAfter)}</span>
        </div>
      ))}
    </div>
  );
}

export function Pager(props: { offset: number; pageSize: number; total: number; onChange: (offset: number) => void }) {
  const { offset, pageSize, total } = props;
  if (total <= pageSize) return null;
  return (
    <div className="x-pagination">
      <span className="num">
        {formatCount(offset + 1)}–{formatCount(Math.min(offset + pageSize, total))} / {formatCount(total)}
      </span>
      <div>
        <button type="button" aria-label="上一页" disabled={offset === 0} onClick={() => props.onChange(Math.max(0, offset - pageSize))}>
          <FiChevronLeft />
        </button>
        <button type="button" aria-label="下一页" disabled={offset + pageSize >= total} onClick={() => props.onChange(offset + pageSize)}>
          <FiChevronRight />
        </button>
      </div>
    </div>
  );
}

export function Loading() {
  return <div className="x-state">加载中…</div>;
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="x-error" role="alert">
      {message}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="x-state">{children}</div>;
}
