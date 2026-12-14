import { useState } from "react";
import { readSnapshot } from "../archive";
import { openZipArchive } from "../archive/zip";
import type { ApiError, ImportBody, KindChanges, SnapshotChanges } from "../shared/api";
import type { Snapshot } from "../shared/snapshot";

type State =
  | { status: "idle" }
  | { status: "working"; step: string }
  | { status: "done"; snapshot: Snapshot; result: SnapshotChanges }
  | { status: "error"; message: string };

async function readZip(file: File): Promise<Snapshot> {
  const zip = await openZipArchive(file);
  try {
    return await readSnapshot(zip);
  } finally {
    await zip.close();
  }
}

async function upload(snapshot: Snapshot): Promise<SnapshotChanges> {
  const res = await fetch("/api/snapshots", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "archive", snapshot } satisfies ImportBody),
  });
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw new Error((body as ApiError | null)?.message ?? `导入失败（HTTP ${res.status}）`);
  return body as SnapshotChanges;
}

export function App() {
  const [state, setState] = useState<State>({ status: "idle" });

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setState({ status: "working", step: `正在读取 ${file.name}…` });
      const snapshot = await readZip(file);
      setState({ status: "working", step: `正在导入 @${snapshot.account.username} 的快照…` });
      setState({ status: "done", snapshot, result: await upload(snapshot) });
    } catch (e) {
      setState({ status: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <main>
      <h1>X Follower</h1>
      <p>选择 X 的账号数据归档（zip）。只在浏览器里读出 follower 和 following 的 ID 列表上传，其他内容不离开浏览器。</p>
      <input
        type="file"
        accept=".zip,application/zip"
        disabled={state.status === "working"}
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {state.status === "working" && <p>{state.step}</p>}
      {state.status === "error" && <p role="alert">{state.message}</p>}
      {state.status === "done" && <ImportSummary {...state} />}
    </main>
  );
}

function ImportSummary({ snapshot, result }: { snapshot: Snapshot; result: SnapshotChanges }) {
  const when = (t: string) => new Date(t).toLocaleString();
  return (
    <section>
      <h2>
        @{snapshot.account.username} · {when(snapshot.takenAt)}
      </h2>
      <p>
        {result.baseline
          ? "这是该账号的第一份快照，作为基线：现有的人都记为关注，关注时间未知。"
          : `变化发生在 ${when(result.previousTakenAt!)} 到 ${when(snapshot.takenAt)} 之间。`}
      </p>
      <KindRow label="Follower" r={result.follower} baseline={result.baseline} />
      <KindRow label="Following" r={result.following} baseline={result.baseline} />
    </section>
  );
}

function KindRow({ label, r, baseline }: { label: string; r: KindChanges; baseline: boolean }) {
  return (
    <p>
      {label}：共 {r.total} 人
      {!baseline && `；新增 ${r.followed.length}，取关 ${r.unfollowed.length}，取关后又关注 ${r.refollowed.length}`}
    </p>
  );
}
