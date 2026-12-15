import { type FormEvent, useState } from "react";
import { FiActivity } from "react-icons/fi";
import { errorMessage, login } from "../api";

/** 登录页：没有会话时代替整个外壳显示。密码只能在服务器上用 `x-follower password` 设置。 */
export function LoginPage({ passwordSet, onLoggedIn }: { passwordSet: boolean; onLoggedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(password);
      onLoggedIn();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <main className="x-login">
      <div className="x-login-card">
        <FiActivity className="x-login-logo" />
        <h1>登录 X Follower</h1>
        {passwordSet ? (
          <form className="x-form" onSubmit={(e) => void submit(e)}>
            {/* 给密码管理器认的用户名：只有一个用户，固定不变。 */}
            <input type="text" name="username" autoComplete="username" value="x-follower" readOnly hidden />
            <div className="x-field">
              <label htmlFor="login-password">密码</label>
              <input
                id="login-password"
                className="x-input"
                type="password"
                name="password"
                autoComplete="current-password"
                autoFocus
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error && <p className="x-form-error">{error}</p>}
            <button type="submit" className="x-solid-button" disabled={busy || password === ""}>
              {busy ? "登录中…" : "登录"}
            </button>
          </form>
        ) : (
          <p className="x-login-hint">
            服务器上还没有设置密码。在运行服务的机器上执行 <code>x-follower password</code>，设好后刷新这个页面。
          </p>
        )}
      </div>
    </main>
  );
}
