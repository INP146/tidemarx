import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { FiBell, FiCheck, FiHome, FiList, FiLogOut, FiMoreHorizontal, FiSettings, FiUpload, FiUsers, FiX } from "react-icons/fi";
import { Link, useLocation } from "wouter";
import type { AccountSummary } from "../../shared/api";
import { errorMessage, logout } from "../api";
import { Logo } from "../logo";
import { AccountAvatar } from "../profiles";
import { formatCount } from "../format";
import { RELATION_LISTS } from "../pages/Relations";

interface NavProps {
  accounts: AccountSummary[];
  current?: AccountSummary;
  importing: boolean;
  onImport: () => void;
}

/** 导航：当前账号下的几个视图，加上和账号无关的任务和设置。 */
function useSections(current?: AccountSummary) {
  const [location] = useLocation();
  const base = current && `/accounts/${current.id}`;
  const sections: { href: string; label: string; icon: ReactNode; also?: string[] }[] =
    current && base
      ? [
          { href: base, label: "概览", icon: <FiHome /> },
          { href: `${base}/changes`, label: "变化", icon: <FiBell /> },
          // 列表：关注者、正在关注、互关三个 tab 都算在这一项里，点进去先看关注者。
          { href: `${base}/followers`, label: "列表", icon: <FiUsers />, also: RELATION_LISTS.map((l) => `${base}/${l.path}`) },
        ]
      : [];
  sections.push({ href: "/tasks", label: "任务", icon: <FiList /> });
  sections.push({ href: "/settings", label: "设置", icon: <FiSettings /> });
  return sections.map(({ also, ...s }) => ({ ...s, active: location === s.href || (also?.includes(location) ?? false) }));
}

const displayName = (a: AccountSummary) => a.displayName || a.username;

export function Sidebar({ accounts, current, importing, onImport }: NavProps) {
  const sections = useSections(current);
  const [menuOpen, setMenuOpen] = useState(false);
  const [location] = useLocation();
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => setMenuOpen(false), [location]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  return (
    <aside className="x-left-rail">
      <div className="x-sidebar">
        {/* 窗口矮时（横屏手机）只有这一段滚动，底部的账号按钮（切换账号的入口）始终露在外面。 */}
        <div className="x-sidebar-scroll">
          <Link href="/" className="x-logo" aria-label="Tidemarx 首页">
            <Logo />
          </Link>
          <nav className="x-nav" aria-label="主导航">
            {sections.map((s) => (
              <Link key={s.href} href={s.href} className={s.active ? "x-nav-item is-active" : "x-nav-item"} title={s.label}>
                {s.icon}
                <span>{s.label}</span>
              </Link>
            ))}
          </nav>
          <button type="button" className="x-post-button" disabled={importing} onClick={onImport} title="导入归档">
            <FiUpload />
            <span>{importing ? "导入中…" : "导入归档"}</span>
          </button>
          <p className="x-side-note">导入时只在浏览器里读出 ID 列表上传，私信等内容不离开浏览器。</p>
        </div>

        {current && (
          <div className="x-account-wrap" ref={menu}>
            {menuOpen && (
              <div className="x-menu">
                <AccountMenu accounts={accounts} current={current} onImport={onImport} />
              </div>
            )}
            <button type="button" className="x-account" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}>
              <AccountAvatar userId={current.id} name={displayName(current)} />
              <span className="x-account-copy">
                <strong>{displayName(current)}</strong>
                <span>@{current.username}</span>
              </span>
              <FiMoreHorizontal className="x-account-more" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

/** 切换账号，或者导入另一份归档（侧边栏菜单和手机抽屉共用）。 */
function AccountMenu({ accounts, current, onImport }: { accounts: AccountSummary[]; current?: AccountSummary; onImport: () => void }) {
  return (
    <>
      {accounts.map((a) => (
        <Link key={a.id} href={`/accounts/${a.id}`} className="x-menu-item">
          <AccountAvatar userId={a.id} name={displayName(a)} />
          <span className="x-account-copy">
            <strong>{displayName(a)}</strong>
            <span>@{a.username}</span>
          </span>
          {a.id === current?.id ? <FiCheck /> : <span />}
        </Link>
      ))}
      <div className="x-menu-sep" />
      <button type="button" className="x-menu-action" onClick={onImport}>
        导入一份归档
      </button>
      <button type="button" className="x-menu-action" onClick={() => logout().catch((e: unknown) => alert(errorMessage(e)))}>
        退出登录
      </button>
    </>
  );
}

/** 手机上：顶栏（头像打开抽屉：当前账号、带文字的导航、导入、切换账号、退出登录）+ 底部导航。 */
export function MobileBars({ accounts, current, importing, onImport, topbar }: NavProps & { topbar: RefObject<HTMLElement | null> }) {
  const sections = useSections(current);
  const [drawer, setDrawer] = useState(false);
  const [location] = useLocation();

  useEffect(() => setDrawer(false), [location]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  return (
    <>
      <header className="x-mobile-topbar" ref={topbar}>
        {current ? (
          <button type="button" className="x-icon-button" onClick={() => setDrawer(true)} aria-label="打开侧栏" aria-expanded={drawer}>
            <AccountAvatar userId={current.id} name={displayName(current)} size={32} />
          </button>
        ) : (
          <span />
        )}
        <Link href="/" className="x-logo" aria-label="Tidemarx 首页">
          <Logo />
        </Link>
        <span />
      </header>

      {sections.length > 0 && (
        <nav className="x-mobile-bottom-nav" aria-label="主导航">
          {sections.map((s) => (
            <Link
              key={s.href}
              href={s.href}
              className={s.active ? "x-mobile-bottom-item is-active" : "x-mobile-bottom-item"}
              aria-label={s.label}
              aria-current={s.active ? "page" : undefined}
            >
              {s.icon}
            </Link>
          ))}
        </nav>
      )}

      {drawer && (
        <div className="x-drawer-layer">
          <button type="button" className="x-drawer-backdrop" onClick={() => setDrawer(false)} aria-label="关闭侧栏" />
          <aside className="x-drawer" role="dialog" aria-modal="true" aria-label="侧栏">
            <div className="x-drawer-head">
              {current ? <AccountAvatar userId={current.id} name={displayName(current)} size={48} /> : <span />}
              <button autoFocus type="button" className="x-icon-button" onClick={() => setDrawer(false)} aria-label="关闭侧栏" title="关闭">
                <FiX />
              </button>
            </div>
            {current && (
              <div className="x-drawer-identity">
                <strong>{displayName(current)}</strong>
                <span>@{current.username}</span>
                <small>
                  <Link href={`/accounts/${current.id}/following`}>
                    <b>{formatCount(current.following)}</b> 正在关注
                  </Link>
                  <Link href={`/accounts/${current.id}/followers`}>
                    <b>{formatCount(current.followers)}</b> 关注者
                  </Link>
                </small>
              </div>
            )}
            <nav className="x-drawer-nav" aria-label="侧栏导航">
              {sections.map((s) => (
                <Link key={s.href} href={s.href} aria-current={s.active ? "page" : undefined}>
                  {s.icon}
                  <span>{s.label}</span>
                </Link>
              ))}
            </nav>
            <button type="button" className="x-post-button" disabled={importing} onClick={onImport}>
              <FiUpload />
              <span>{importing ? "导入中…" : "导入归档"}</span>
            </button>
            {accounts.length > 1 && (
              <div className="x-drawer-accounts">
                <h2>切换账号</h2>
                {accounts.map((a) => (
                  <Link key={a.id} href={`/accounts/${a.id}`} className="x-menu-item">
                    <AccountAvatar userId={a.id} name={displayName(a)} />
                    <span className="x-account-copy">
                      <strong>{displayName(a)}</strong>
                      <span>@{a.username}</span>
                    </span>
                    {a.id === current?.id ? <FiCheck /> : <span />}
                  </Link>
                ))}
              </div>
            )}
            <button type="button" className="x-drawer-logout" onClick={() => logout().catch((e: unknown) => alert(errorMessage(e)))}>
              <FiLogOut />
              <span>退出登录</span>
            </button>
          </aside>
        </div>
      )}
    </>
  );
}
