import { useStartTracking } from "../api";
import { Header } from "../components";

/** 还没有任何账号时的首页。 */
export function WelcomePage() {
  const startTracking = useStartTracking();
  return (
    <>
      <Header title="Tidemarx" />
      <section className="x-welcome">
        <h2>还没有数据</h2>
        <p>添加一个要追踪的账号，有两种起点：</p>
        <ol className="x-steps">
          <li>
            <strong>自己的号：导入归档</strong>
            <span>
              X 上打开“设置 → 你的账号 → 下载数据归档”，通常一两天后能下载 zip。只在浏览器里读出关注者和正在关注的 ID 列表上传，私信等内容不离开浏览器。以后每份新归档都会和上一份比对，记下这段时间里谁关注了、谁取关了。
            </span>
          </li>
          <li>
            <strong>公开账号：按 handle 添加</strong>
            <span>要先在设置里添加一个小号。添加后打开自动采集，第一次采集就是起点，之后定时比对。</span>
          </li>
        </ol>
        <button type="button" className="x-solid-button" onClick={startTracking}>
          追踪账号
        </button>
      </section>
    </>
  );
}
