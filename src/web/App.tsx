import { useCallback, useEffect, useMemo, useState } from "react";
import type { SiteSettings } from "../shared/api";
import { DataVersion, errorMessage, getAuthStatus, getJson, onUnauthorized, Settings } from "./api";
import { ErrorBox } from "./components";
import { LoginPage } from "./pages/Login";
import { Shell } from "./shell/shell";
import { setTimeZone } from "./timeZone";
import { UpdateStatusProvider } from "./updateNotice";

// 入口：先确认已登录（没登录只显示登录页），再进外壳（shell/）。

type AuthState = { status: "loading" } | { status: "in" } | { status: "out"; passwordSet: boolean } | { status: "error"; message: string };

export function App() {
  const [auth, setAuth] = useState<AuthState>({ status: "loading" });
  const check = useCallback(
    () =>
      getAuthStatus().then(
        (s) => setAuth(s.authenticated ? { status: "in" } : { status: "out", passwordSet: s.passwordSet }),
        (e: unknown) => setAuth({ status: "error", message: errorMessage(e) }),
      ),
    [],
  );
  // 先问一次有没有登录；之后任何接口说“没登录”（会话过期、退出、改了密码）就回到登录页。
  useEffect(() => {
    void check();
    return onUnauthorized(() => void check());
  }, [check]);

  if (auth.status === "loading") return null;
  if (auth.status === "error") {
    return (
      <main className="x-login">
        <ErrorBox message={auth.message} />
      </main>
    );
  }
  if (auth.status === "out") return <LoginPage passwordSet={auth.passwordSet} onLoggedIn={() => setAuth({ status: "in" })} />;
  return <SignedIn />;
}

/**
 * 登录以后：先取全站设置，设好时区（日期显示、日期范围、概览的分段都按它算，见 timeZone.ts）再渲染页面。
 * 设置页改了时区时整个外壳按新时区重新渲染（key）。
 */
function SignedIn() {
  const [version, setVersion] = useState(0);
  const [settings, setSettings] = useState<SiteSettings | { error: string } | null>(null);
  useEffect(() => {
    getJson<SiteSettings>("/settings").then(
      (s) => {
        setTimeZone(s.timeZone);
        setSettings(s);
      },
      (e: unknown) => setSettings({ error: errorMessage(e) }),
    );
  }, []);
  const context = useMemo(
    () =>
      settings && !("error" in settings)
        ? {
            settings,
            update: (next: SiteSettings) => {
              setTimeZone(next.timeZone);
              setSettings(next);
            },
          }
        : null,
    [settings],
  );

  if (settings === null) return null;
  if ("error" in settings) {
    return (
      <main className="x-login">
        <ErrorBox message={settings.error} />
      </main>
    );
  }
  return (
    <Settings.Provider value={context}>
      <DataVersion.Provider value={version}>
        <UpdateStatusProvider>
          <Shell key={settings.timeZone} onImported={() => setVersion((v) => v + 1)} />
        </UpdateStatusProvider>
      </DataVersion.Provider>
    </Settings.Provider>
  );
}
