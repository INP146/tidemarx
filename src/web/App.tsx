import { useEffect, useState } from "react";

export function App() {
  const [health, setHealth] = useState<string>("…");
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json() as Promise<{ imports: number }>)
      .then((h) => setHealth(`已导入 ${h.imports} 份归档`))
      .catch((e: unknown) => setHealth(`API 不可用：${String(e)}`));
  }, []);
  return (
    <main>
      <h1>X Follower</h1>
      <p>{health}</p>
    </main>
  );
}
