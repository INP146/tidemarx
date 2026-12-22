import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { FiBarChart2, FiBell, FiList, FiLogOut, FiMenu, FiSearch, FiSettings, FiUserPlus, FiUsers, FiX } from "react-icons/fi";
import { Link, useLocation } from "wouter";
import { errorMessage, logout } from "../api";
import { Logo } from "../logo";

interface NavProps {
  importing: boolean;
  /** 打开“追踪一个账号”（按 handle 添加，或者导入归档）。 */
  onTrack: () => void;
}

/**
 * 全站的导航，不属于某个账号（设计见 docs/modules.md「导航」）。bottom：也放在手机底部，其余在手机上只在抽屉里。
 * 帖子做好以后最前面加“首页”。
 */
const SECTIONS: { href: string; label: string; icon: ReactNode; bottom?: true }[] = [
  { href: "/accounts", label: "账号", icon: <FiUsers />, bottom: true },
  { href: "/notifications", label: "通知", icon: <FiBell />, bottom: true },
  { href: "/search", label: "搜索", icon: <FiSearch />, bottom: true },
  { href: "/stats", label: "统计", icon: <FiBarChart2 />, bottom: true },
  { href: "/tasks", label: "任务", icon: <FiList /> },
  { href: "/settings", label: "设置", icon: <FiSettings /> },
];

const signOut = () => logout().catch((e: unknown) => alert(errorMessage(e)));

export function Sidebar({ importing, onTrack }: NavProps) {
  const [location] = useLocation();
  return (
    <aside className="x-left-rail">
      <div className="x-sidebar">
        {/* 窗口矮时（横屏手机）只有这一段滚动，底部的“退出登录”始终露在外面。 */}
        <div className="x-sidebar-scroll">
          <Link href="/" className="x-logo" aria-label="Tidemarx 首页">
            <Logo />
          </Link>
          <nav className="x-nav" aria-label="主导航">
            {SECTIONS.map((s) => (
              <Link key={s.href} href={s.href} className={location === s.href ? "x-nav-item is-active" : "x-nav-item"} aria-current={location === s.href ? "page" : undefined} title={s.label}>
                {s.icon}
                <span>{s.label}</span>
              </Link>
            ))}
          </nav>
          <button type="button" className="x-post-button" disabled={importing} onClick={onTrack} title="追踪账号">
            <FiUserPlus />
            <span>{importing ? "导入中…" : "追踪账号"}</span>
          </button>
          <p className="x-side-note">按 handle 添加任何公开账号；不想用小号时导入自己的归档。</p>
        </div>
        <button type="button" className="x-nav-item" onClick={signOut} title="退出登录">
          <FiLogOut />
          <span>退出登录</span>
        </button>
      </div>
    </aside>
  );
}

/** 手机上：顶栏（菜单按钮打开抽屉：带文字的全部导航、追踪账号、退出登录）+ 底部导航。 */
export function MobileBars({ importing, onTrack, topbar }: NavProps & { topbar: RefObject<HTMLElement | null> }) {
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
        <button type="button" className="x-icon-button" onClick={() => setDrawer(true)} aria-label="打开侧栏" aria-expanded={drawer}>
          <FiMenu />
        </button>
        <Link href="/" className="x-logo" aria-label="Tidemarx 首页">
          <Logo />
        </Link>
        <span />
      </header>

      <nav className="x-mobile-bottom-nav" aria-label="主导航">
        {SECTIONS.filter((s) => s.bottom).map((s) => (
          <Link
            key={s.href}
            href={s.href}
            className={location === s.href ? "x-mobile-bottom-item is-active" : "x-mobile-bottom-item"}
            aria-label={s.label}
            aria-current={location === s.href ? "page" : undefined}
          >
            {s.icon}
          </Link>
        ))}
      </nav>

      {drawer && (
        <div className="x-drawer-layer">
          <button type="button" className="x-drawer-backdrop" onClick={() => setDrawer(false)} aria-label="关闭侧栏" />
          <aside className="x-drawer" role="dialog" aria-modal="true" aria-label="侧栏">
            <div className="x-drawer-head">
              <Logo className="x-drawer-logo" />
              <button autoFocus type="button" className="x-icon-button" onClick={() => setDrawer(false)} aria-label="关闭侧栏" title="关闭">
                <FiX />
              </button>
            </div>
            <nav className="x-drawer-nav" aria-label="侧栏导航">
              {SECTIONS.map((s) => (
                // 点当前这一页时地址不变，抽屉要自己关上。
                <Link key={s.href} href={s.href} aria-current={location === s.href ? "page" : undefined} onClick={() => setDrawer(false)}>
                  {s.icon}
                  <span>{s.label}</span>
                </Link>
              ))}
            </nav>
            <button
              type="button"
              className="x-post-button"
              disabled={importing}
              onClick={() => {
                setDrawer(false);
                onTrack();
              }}
            >
              <FiUserPlus />
              <span>{importing ? "导入中…" : "追踪账号"}</span>
            </button>
            <button type="button" className="x-drawer-logout" onClick={signOut}>
              <FiLogOut />
              <span>退出登录</span>
            </button>
          </aside>
        </div>
      )}
    </>
  );
}
