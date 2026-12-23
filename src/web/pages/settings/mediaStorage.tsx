import { useEffect, useState } from "react";
import type { MediaStorage } from "../../../shared/api";
import { sendJson, useApi } from "../../api";
import { formatBytes, formatCount } from "../../format";
import { useAction } from "../../collect/schedule";
import { SettingRow } from "./parts";

const POLL_MS = 5000;

/** 图片和视频下载到哪了、占多少空间。一个都没有时不显示。 */
export function MediaSetting() {
  const [nonce, setNonce] = useState(0);
  const storage = useApi<MediaStorage>("/media", nonce);
  const { busy, error, run } = useAction(() => setNonce((n) => n + 1));
  const pending = storage.status === "ok" && storage.data.pending > 0;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNonce((n) => n + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [pending]);
  if (storage.status !== "ok") return null;
  const s = storage.data;
  if (s.done + s.pending + s.failed + s.skipped === 0) return null;

  return (
    <SettingRow
      title="图片和视频"
      description={
        <span className="num">
          已下载 {formatCount(s.done)} 个，占 {formatBytes(s.bytes)}
          {s.freeBytes !== null && `，磁盘还剩 ${formatBytes(s.freeBytes)}`}。
          {s.pending > 0 && `还有 ${formatCount(s.pending)} 个等着下载${s.paused ? "" : "，自动进行"}。`}
          {s.failed > 0 && `${formatCount(s.failed)} 个下载不了，多半是 X 上已经没有了。`}
          {s.skipped > 0 && `${formatCount(s.skipped)} 个按设置没有下载。`}
        </span>
      }
      control={
        s.failed > 0 && (
          <button type="button" className="x-outline-button" disabled={busy} onClick={() => run(() => sendJson("POST", "/media/retry"))}>
            重试失败的
          </button>
        )
      }
    >
      {s.paused && <p className="x-form-error">现在停着：{s.paused}。之后会自动再试。</p>}
      {error && <p className="x-form-error">{error}</p>}
    </SettingRow>
  );
}
