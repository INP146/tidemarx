import { useStartImport } from "../api";
import { PageHeader, Panel } from "../components";

/** 还没有任何账号时的首页。 */
export function WelcomePage() {
  const startImport = useStartImport();
  return (
    <>
      <PageHeader title="还没有数据" subtitle="导入一份 X 的账号数据归档，作为追踪的起点。" />
      <Panel className="welcome">
        <ol className="steps">
          <li>
            <strong>申请归档</strong>
            <span className="muted">X 上打开“设置 → 你的账号 → 下载数据归档”，通常一两天后能下载 zip。</span>
          </li>
          <li>
            <strong>导入</strong>
            <span className="muted">只在浏览器里读出 follower 和 following 的 ID 列表上传，私信等内容不离开浏览器。</span>
          </li>
          <li>
            <strong>以后定期再导入</strong>
            <span className="muted">每份新归档都会和上一份比对，记下这段时间里谁关注了、谁取关了。</span>
          </li>
        </ol>
        <button type="button" className="btn btn-primary" onClick={startImport}>
          导入归档
        </button>
      </Panel>
    </>
  );
}
