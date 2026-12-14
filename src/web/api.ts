import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ApiError, ImportBody, SnapshotChanges } from "../shared/api";
import type { Snapshot } from "../shared/snapshot";

// 前端访问 /api 的唯一入口。接口类型都来自 src/shared/api.ts。

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw new Error((body as ApiError | null)?.message ?? `请求失败（HTTP ${res.status}）`);
  return body as T;
}

export const getJson = <T>(path: string) => request<T>(path);

export const uploadSnapshot = (snapshot: Snapshot) =>
  request<SnapshotChanges>("/snapshots", {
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

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 数据版本：每导入一次加一，读数据的页面据此重新请求。 */
export const DataVersion = createContext(0);

/** 打开文件选择框，导入一份归档（由外壳提供）。 */
export const StartImport = createContext<() => void>(() => {});
export const useStartImport = () => useContext(StartImport);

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
