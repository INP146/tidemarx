import { useCallback, useEffect, useState } from "react";
import { DataVersion, errorMessage, getAuthStatus, onUnauthorized } from "./api";
import { ErrorBox } from "./components";
import { LoginPage } from "./pages/Login";
import { Shell } from "./shell/shell";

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

function SignedIn() {
  const [version, setVersion] = useState(0);
  return (
    <DataVersion.Provider value={version}>
      <Shell onImported={() => setVersion((v) => v + 1)} />
    </DataVersion.Provider>
  );
}
