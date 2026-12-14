import { useState } from "react";
import { ArchiveError, readSnapshot, type Snapshot } from "../archive";
import { openZipArchive } from "../archive/zip";

type State =
  | { status: "idle" }
  | { status: "reading"; fileName: string }
  | { status: "done"; fileName: string; snapshot: Snapshot; ms: number }
  | { status: "error"; fileName: string; message: string };

async function readZip(file: File): Promise<Snapshot> {
  const zip = await openZipArchive(file);
  try {
    return await readSnapshot(zip);
  } finally {
    await zip.close();
  }
}

export function App() {
  const [state, setState] = useState<State>({ status: "idle" });

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setState({ status: "reading", fileName: file.name });
    const start = performance.now();
    try {
      const snapshot = await readZip(file);
      setState({ status: "done", fileName: file.name, snapshot, ms: performance.now() - start });
    } catch (e) {
      const message = e instanceof ArchiveError ? e.message : `读取失败：${String(e)}`;
      setState({ status: "error", fileName: file.name, message });
    }
  };

  return (
    <main>
      <h1>X Follower</h1>
      <p>选择 X 的账号数据归档（zip）。只在浏览器里读取 follower 和 following，暂不上传。</p>
      <input type="file" accept=".zip,application/zip" onChange={(e) => void onFile(e.target.files?.[0])} />
      {state.status === "reading" && <p>正在读取 {state.fileName}…</p>}
      {state.status === "error" && <p role="alert">{state.fileName}：{state.message}</p>}
      {state.status === "done" && <SnapshotSummary {...state} />}
    </main>
  );
}

function SnapshotSummary({ snapshot: s, ms }: { snapshot: Snapshot; ms: number }) {
  return (
    <dl>
      <dt>账号</dt>
      <dd>
        @{s.account.username}（{s.account.displayName}，ID {s.account.id}）
      </dd>
      <dt>归档生成时间</dt>
      <dd>{new Date(s.takenAt).toLocaleString()}</dd>
      <dt>Follower</dt>
      <dd>{s.followers.length} 人</dd>
      <dt>Following</dt>
      <dd>{s.following.length} 人</dd>
      <dt>读取耗时</dt>
      <dd>{Math.round(ms)} ms</dd>
    </dl>
  );
}
