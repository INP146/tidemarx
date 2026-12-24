import { createContext, useContext, useEffect, useRef, useState } from "react";
import { type ApiError, type AuthStatus, type ImportBody, type LoginBody, type ImportResult, type SiteSettings, UNAUTHORIZED } from "../shared/api";
import type { Snapshot } from "../shared/snapshot";

// 前端访问 /api 的唯一入口。接口类型都来自 src/shared/api.ts。

/** 任何接口返回“没登录”时通知外壳换成登录页（会话过期、在别处退出、改了密码）。 */
const unauthorizedListeners = new Set<() => void>();
export function onUnauthorized(listener: () => void) {
  unauthorizedListeners.add(listener);
  return () => void unauthorizedListeners.delete(listener);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new Error("连不上服务器，检查网络，或者服务是不是在运行。");
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (res.status === 401 && (body as ApiError | null)?.error === UNAUTHORIZED) unauthorizedListeners.forEach((l) => l());
  if (!res.ok) throw new Error((body as ApiError | null)?.message ?? fallbackMessage(res.status));
  return body as T;
}

/**
 * 后端没给出说明时的提示。502–504 而且不是我们自己的 JSON 错误，说明请求根本没到后端：
 * 开发时是 Vite 转发失败（后端没起来，或者启动时出错退出了，比如数据库结构对不上），
 * 经过 Cloudflare Tunnel 或反向代理时是服务没在运行。原因在运行后端的终端或日志里。
 */
function fallbackMessage(status: number): string {
  if (status === 502 || status === 503 || status === 504) {
    return `后端服务没有响应（HTTP ${status}）：可能没在运行，或者启动时出错退出了。看运行它的终端（npm run dev）或日志里的报错。`;
  }
  return `请求失败（HTTP ${status}）`;
}

export const getJson = <T>(path: string) => request<T>(path);

export const uploadSnapshot = (snapshot: Snapshot) =>
  request<ImportResult>("/snapshots", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "archive", snapshot } satisfies ImportBody),
  });

/** 改数据的请求（设置页用）。成功时返回响应体，失败时抛出带中文 message 的 Error。 */
export const sendJson = <T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown) =>
  request<T>(path, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });

// ---- 登录（设计见 docs/architecture.md「登录」） ----

export const getAuthStatus = () => request<AuthStatus>("/auth/session");
export const login = (password: string) => sendJson<{ ok: true }>("POST", "/auth/login", { password } satisfies LoginBody);
export async function logout() {
  await sendJson("POST", "/auth/logout");
  unauthorizedListeners.forEach((l) => l());
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 数据版本：每导入一次加一，读数据的页面据此重新请求。 */
export const DataVersion = createContext(0);

/** 数据变了（导入、确认试跑、添加账号之后），让读数据的页面重新请求（由外壳提供）。 */
export const DataChanged = createContext<() => void>(() => {});
export const useDataChanged = () => useContext(DataChanged);

/** 全站设置（时区），登录后先取到它才渲染页面；update 在设置页改了以后换上新的（由 App 提供）。 */
export const Settings = createContext<{ settings: SiteSettings; update: (next: SiteSettings) => void } | null>(null);
export function useSettings() {
  const value = useContext(Settings);
  if (!value) throw new Error("useSettings 只能在登录后的页面里用");
  return value;
}

/** 打开“追踪一个账号”对话框：按 handle 添加，或者导入归档（由外壳提供）。 */
export const StartTracking = createContext<() => void>(() => {});
export const useStartTracking = () => useContext(StartTracking);

export type Loaded<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };

/**
 * GET 一个接口；路径、数据版本或 nonce 变了就重新请求。
 * 换了路径时先显示加载中；同一个路径重新请求（导入后、页面自己刷新）时保留旧数据，拿到新的再换掉。
 */
export function useApi<T>(path: string, nonce = 0): Loaded<T> {
  const version = useContext(DataVersion);
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  const loadedPath = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    if (loadedPath.current !== path) setState({ status: "loading" });
    getJson<T>(path).then(
      (data) => {
        if (!live) return;
        loadedPath.current = path;
        setState({ status: "ok", data });
      },
      (e: unknown) => live && setState({ status: "error", message: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [path, version, nonce]);
  return state;
}

/**
 * 不停地查一个接口：every 看着这次的结果决定隔多久再查（毫秒）。收到回应以后才开始计时，网络慢时不会越积越多。
 * 出错了也接着查。第二个返回值是现在就再查一次。
 */
export function usePolling<T>(path: string, every: (data: T) => number): [Loaded<T>, () => void] {
  const [nonce, setNonce] = useState(0);
  const loaded = useApi<T>(path, nonce);
  const again = () => setNonce((n) => n + 1);
  useEffect(() => {
    if (loaded.status === "loading") return;
    const timer = setTimeout(again, loaded.status === "ok" ? every(loaded.data) : RETRY_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
  return [loaded, again];
}

const RETRY_MS = 15_000;
