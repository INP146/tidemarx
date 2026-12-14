import { createContext, useContext, useEffect, useState } from "react";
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

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 数据版本：每导入一次加一，读数据的页面据此重新请求。 */
export const DataVersion = createContext(0);

/** 打开文件选择框，导入一份归档（由外壳提供）。 */
export const StartImport = createContext<() => void>(() => {});
export const useStartImport = () => useContext(StartImport);

export type Loaded<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };

/** GET 一个接口；路径或数据版本变了就重新请求。 */
export function useApi<T>(path: string): Loaded<T> {
  const version = useContext(DataVersion);
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    getJson<T>(path).then(
      (data) => live && setState({ status: "ok", data }),
      (e: unknown) => live && setState({ status: "error", message: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [path, version]);
  return state;
}
