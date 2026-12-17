import { Link } from "wouter";
import { useStartImport } from "../api";
import { Header } from "../components";

/** 还没有任何账号时的首页。 */
export function WelcomePage() {
  const startImport = useStartImport();
  return (
    <>
      <Header title="Tidemarx" />
      <section className="x-welcome">
        <h2>还没有数据</h2>
        <p>导入一份 X 的账号数据归档，作为追踪的起点。</p>
        <ol className="x-steps">
          <li>
            <strong>申请归档</strong>
            <span>X 上打开“设置 → 你的账号 → 下载数据归档”，通常一两天后能下载 zip。</span>
          </li>
          <li>
            <strong>导入</strong>
            <span>只在浏览器里读出关注者和正在关注的 ID 列表上传，私信等内容不离开浏览器。</span>
          </li>
          <li>
            <strong>以后定期再导入</strong>
            <span>每份新归档都会和上一份比对，记下这段时间里谁关注了、谁取关了。</span>
          </li>
        </ol>
        <button type="button" className="x-solid-button" onClick={startImport}>
          导入归档
        </button>
        <p className="muted">
          没有归档的公开账号，也可以在<Link href="/settings">设置</Link>里添加一个小号，再用“追踪账号”按 handle 添加，第一次采集就是起点。
        </p>
      </section>
    </>
  );
}
