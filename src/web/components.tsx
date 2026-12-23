import { Popover } from "@base-ui/react/popover";
import { Fragment, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { FiArrowLeft, FiCheck, FiChevronLeft, FiChevronRight, FiExternalLink, FiFilter, FiInfo } from "react-icons/fi";
import { LuArrowDownUp } from "react-icons/lu";
import { Link, useLocation } from "wouter";
import type { ListSort } from "../shared/api";
import type { RelationKind } from "../shared/snapshot";
import { CHANGE_LABEL, type ChangeRow, type ChangeType } from "./changes";
import { formatCount, formatExact, formatWindow } from "./format";
import { goBack, switchTab } from "./history";
import { ProfileBio, ProfileMarks, profileName, UserAvatar, useProfile } from "./profiles";
import { UpdateBadge } from "./updateNotice";

export const KIND_LABEL: Record<RelationKind, string> = { follower: "关注者", following: "关注" };

/** 一个人的详情页（src/web/pages/Person.tsx）。withId：只看他和这个被追踪账号之间的事件，从某个账号的页面点进来时带上。 */
export const personUrl = (userId: string, withId?: string) => (withId ? `/users/${userId}/events?with=${withId}` : `/users/${userId}`);
/** 详情页，并且打开采集设置的面板（只有在追踪的账号有）。 */
export const collectUrl = (accountId: string) => `/users/${accountId}?collect=1`;

export const xUserUrl = (userId: string) => `https://x.com/i/user/${userId}`;

export interface Tab {
  /** 在这一排里唯一，记滚动位置时用它认标签。 */
  id: string;
  /** 第一次点进来的地址；看过的标签切回去时带着离开时的筛选和翻页。 */
  href: string;
  label: string;
  active: boolean;
  /** 代替链接显示的内容（带菜单的标签）。 */
  content?: ReactNode;
}

/** 同一页的一排标签。切换不增加历史条目，返回箭头回到的是来时的页面；切回看过的标签时恢复离开时的滚动位置（见 history.ts 的 switchTab）。 */
export function Tabs({ label, tabs }: { label?: string; tabs: Tab[] }) {
  const [, navigate] = useLocation();
  const active = tabs.find((t) => t.active);
  return (
    <nav className="x-tabs" aria-label={label}>
      {tabs.map((t) =>
        t.content ? (
          <Fragment key={t.id}>{t.content}</Fragment>
        ) : (
          <Link
            key={t.id}
            href={t.href}
            className={t.active ? "is-active" : undefined}
            aria-current={t.active ? "page" : undefined}
            onClick={(e: MouseEvent<HTMLElement>) => {
              // 按着 Ctrl、⌘ 等点的不会到这里（wouter 先放过），照常在新标签页打开。
              e.preventDefault();
              switchTab(e.currentTarget.parentElement!, active?.id ?? t.id, t.id, t.href, navigate);
            }}
          >
            <span>{t.label}</span>
          </Link>
        ),
      )}
    </nav>
  );
}

/** 内容区顶部吸顶的标题栏：不给标题时只有 tab（列表页）。可选的返回箭头（站内有上一页就后退，否则去 back 给的页面）、标题和一行补充信息，右边放操作；下面可带一排切换 tab，和标题栏一起吸顶。 */
export function Header(props: { title?: ReactNode; subtitle?: ReactNode; back?: string; actions?: ReactNode; tabs?: Tab[]; tabsLabel?: string }) {
  const [, navigate] = useLocation();
  return (
    <header className="x-header">
      {props.title !== undefined && (
        <div className="x-header-bar">
          {props.back && (
            <button type="button" className="x-icon-button" aria-label="返回" title="返回" onClick={() => goBack(props.back!, navigate)}>
              <FiArrowLeft />
            </button>
          )}
          <div className="x-header-copy">
            <h1>{props.title}</h1>
            {props.subtitle && <span>{props.subtitle}</span>}
          </div>
          {props.actions}
          <UpdateBadge />
        </div>
      )}
      {props.tabs && <Tabs label={props.tabsLabel} tabs={props.tabs} />}
    </header>
  );
}

/** 贴边的区块：标题一行（右边可放链接），下面是内容。 */
export function Section(props: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="x-section">
      <header className="x-section-head">
        <h2>{props.title}</h2>
        {props.aside && <div className="x-section-aside">{props.aside}</div>}
      </header>
      {props.children}
    </section>
  );
}

/** ⓘ 按钮，弹出一段详细说明。悬停就打开，触屏和键盘上是点开。纯文字的说明放在 x-info-notes 里，一段一个 <p>。 */
export function InfoPopover({ label, align = "center", children }: { label: string; align?: "start" | "center"; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger className="x-info-button" aria-label={label} openOnHover delay={100} closeDelay={100}>
        <FiInfo aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="x-info-positioner" side="bottom" align={align} sideOffset={4} collisionPadding={16}>
          <Popover.Popup className="x-info-popup" aria-label={label}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 一组圆角筛选按钮，前面写明筛的是什么，选中的是反色。 */
export function FilterPills<T extends string>(props: {
  label: string;
  hideLabel?: boolean;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="x-filter-group" role="group" aria-label={props.label}>
      {!props.hideLabel && <span className="x-filter-label" aria-hidden>{props.label}</span>}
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

export interface FilterOption {
  id: string;
  label: string;
  /** 选项下面一行灰色的小字。 */
  hint?: string;
  /** 方框左边的条数。 */
  count?: number;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * 工具栏上的图标按钮，点开是一个下拉菜单（同 X 的下拉菜单）。active 时图标变成强调色，提示现在不是默认状态。
 * 点菜单外面或按 Esc 关上；children 拿到 close，选完就关的菜单（单选）用得上。
 */
function MenuButton(props: { icon: ReactNode; label: string; active: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="x-filter-menu-wrap" ref={wrap}>
      <button
        type="button"
        className={props.active ? "x-icon-button x-filter-button is-active" : "x-icon-button x-filter-button"}
        aria-label={props.label}
        title={props.label}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
      >
        {props.icon}
      </button>
      {open && <div className="x-filter-menu">{props.children(() => setOpen(false))}</div>}
    </div>
  );
}

interface FilterProps {
  groups: readonly { label: string; options: readonly FilterOption[] }[];
  active: boolean;
  onReset: () => void;
}

/** 筛选菜单：一个漏斗图标，点开是分组的勾选项。 */
export function FilterMenu(props: FilterProps) {
  return (
    <MenuButton icon={<FiFilter />} label="筛选" active={props.active}>
      {() => <FilterGroups {...props} />}
    </MenuButton>
  );
}

/** 筛选菜单的内容：分组的勾选项，有筛选时最下面是“清除筛选”。 */
export function FilterGroups(props: FilterProps) {
  return (
    <>
      {props.groups.map((g) => (
        <fieldset key={g.label} className="x-filter-menu-group">
          <legend>{g.label}</legend>
          {g.options.map((o) => (
            <Checkbox key={o.id} {...o} />
          ))}
        </fieldset>
      ))}
      {props.active && (
        <button type="button" className="x-filter-menu-reset" onClick={props.onReset}>
          清除筛选
        </button>
      )}
    </>
  );
}

/** 变化页和列表页共用的排列方式，第一项是默认（地址里不写）。 */
export const SORT_OPTIONS: readonly { value: ListSort; label: string }[] = [
  { value: "newest", label: "从新到旧" },
  { value: "oldest", label: "从旧到新" },
];
/** 地址里的 `sort`：只认 oldest，其余都是默认；写回时默认的去掉。 */
export const querySort = (raw: string | null): ListSort => (raw === "oldest" ? "oldest" : "newest");
export const sortParam = (sort: ListSort) => (sort === "newest" ? undefined : sort);

/** 排列方式菜单：单选，选中的一项右边打勾，选完就关。不是第一项（默认）时图标变成强调色。 */
export function SortMenu<T extends string>(props: { options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void }) {
  return (
    <MenuButton icon={<LuArrowDownUp />} label="排列方式" active={props.value !== props.options[0]?.value}>
      {(close) => (
        <fieldset className="x-filter-menu-group">
          <legend>排列方式</legend>
          {props.options.map((o) => (
            <label key={o.value} className="x-check">
              <span className="x-check-text">
                <span>{o.label}</span>
              </span>
              <input
                type="radio"
                name="sort"
                checked={o.value === props.value}
                onChange={() => {
                  props.onChange(o.value);
                  close();
                }}
              />
              <span className="x-check-box is-radio" aria-hidden>
                <FiCheck />
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </MenuButton>
  );
}

/** 菜单里的一行勾选项：文字在左，方框在右（同 X）。真的 input 透明地盖满整行，键盘和读屏照常可用。 */
export function Checkbox(o: FilterOption) {
  return (
    <label className={o.disabled ? "x-check is-disabled" : "x-check"}>
      <span className="x-check-text">
        <span>{o.label}</span>
        {o.hint && <small>{o.hint}</small>}
      </span>
      {o.count !== undefined && <span className="x-check-count num">{formatCount(o.count)}</span>}
      <input type="checkbox" checked={o.checked} disabled={o.disabled} onChange={(e) => o.onChange(e.target.checked)} />
      <span className="x-check-box" aria-hidden>
        <FiCheck />
      </span>
    </label>
  );
}

/** 本期的增减：+关注（含取关后又关注） −取关，为 0 时变灰。 */
export function Deltas({ up, down }: { up: number; down: number }) {
  return (
    <span className="deltas">
      <span className={up ? "up" : "zero"}>+{formatCount(up)}</span>
      <span className={down ? "down" : "zero"}>−{formatCount(down)}</span>
    </span>
  );
}

/** 变化类型：带颜色的圆点和文字；pill 时是带底色的圆角标签（用户列表右边，X 放关注按钮的位置）。 */
export function ChangeStatus({ type, pill }: { type: ChangeType; pill?: boolean }) {
  return (
    <span className={`x-status is-${type}${pill ? " is-pill" : ""}`}>
      <i />
      {CHANGE_LABEL[type]}
    </span>
  );
}

/**
 * 列表里的一个人，照 X 网页版的用户列表：头像，名字（认证、锁推标记）和 @handle（when 接在 handle 后面，同 X 帖子里的“@handle · 时间”），
 * 可选的下面一行补充信息，再下面是简介。
 * 资料还没查到时先显示 ID。整行点进详情页；给了 accountId 时事件只看和这个账号有关的。known：资料还没有时也已经知道的名字（被追踪的账号）。右边放这一行的状态，
 * ↗ 到 X 上看（按 ID 打开，对方改了 handle 也打得开）；menu 是它旁边的“···”。
 */
export function UserCell(props: { accountId?: string; userId: string; known?: { username: string; displayName: string }; meta?: ReactNode; when?: ReactNode; aside?: ReactNode; menu?: ReactNode; compact?: boolean }) {
  const { accountId, userId, known } = props;
  const profile = useProfile(userId);
  const name = profileName(profile) ?? (known && (known.displayName || known.username));
  const username = profile?.username ?? known?.username;
  const href = personUrl(userId, accountId);
  const [, navigate] = useLocation();
  const open = (e: MouseEvent<HTMLElement>) => {
    // 这一行打开的面板、对话框挂在 body 上，但 React 的事件照样冒泡到这里，不算点了这一行。
    if (!e.currentTarget.contains(e.target as Node)) return;
    // 点到里面的链接、按钮，或者是在选文字，交给它们自己。
    if ((e.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
    navigate(href);
  };
  return (
    <div className="x-user-cell" onClick={open}>
      <UserAvatar profile={profile} size={40} fallbackName={name} />
      <div className="x-user-cell-body">
        <div className="x-user-cell-top">
          <div className="x-user-cell-names">
            <Link className="x-user-cell-name" href={href} title={userId}>
              {name ? <strong>{name}</strong> : <strong className="num">{userId}</strong>}
              <ProfileMarks profile={profile} />
            </Link>
            {(username || props.when) && (
              <div className="x-user-cell-sub">
                {username && <span className="x-user-cell-handle">@{username}</span>}
                {props.when && (
                  <span className="x-user-cell-when">
                    {username && <span aria-hidden>{"\u00a0·\u00a0"}</span>}
                    {props.when}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="x-user-cell-aside">
            {props.aside}
            <a className="x-ext" href={xUserUrl(userId)} target="_blank" rel="noreferrer" title="在 X 上打开" aria-label="在 X 上打开">
              <FiExternalLink />
            </a>
            {props.menu}
          </div>
        </div>
        {props.meta && <div className="x-user-cell-meta">{props.meta}</div>}
        {!props.compact && profile?.description && <ProfileBio profile={profile} />}
      </div>
    </div>
  );
}

/** 变化列表：变化页、右栏的“最近变化”（compact：不显示简介，同 X 的“推荐关注”）共用。 */
export function ChangeList({ rows, accountId, compact }: { rows: readonly ChangeRow[]; accountId: string; compact?: boolean }) {
  return (
    <div className="x-user-list">
      {rows.map((r) => (
        <UserCell
          key={`${r.snapshotId}/${r.kind}/${r.type}/${r.userId}`}
          accountId={accountId}
          userId={r.userId}
          compact={compact}
          aside={<ChangeStatus type={r.type} pill />}
          meta={
            <>
              {KIND_LABEL[r.kind]} · {formatWindow(r.notBefore, r.notAfter)}
            </>
          }
        />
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
        {formatExact(offset + 1)}–{formatExact(Math.min(offset + pageSize, total))} / {formatExact(total)}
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
  // 包一层：.x-state 是 grid，直接放文字和链接会被拆成几个格子、各占一行。
  return (
    <div className="x-state">
      <div>{children}</div>
    </div>
  );
}
