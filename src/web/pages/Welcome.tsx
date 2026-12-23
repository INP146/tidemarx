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
            <strong>按 handle 添加（推荐）</strong>
            <span>
              任何公开账号都行，包括你自己的。先在设置里添加一个小号，再追踪它、打开自动采集，第一次采集就是起点，之后定时比对，名字和头像也跟着列表一起更新。
            </span>
          </li>
          <li>
            <strong>导入归档</strong>
            <span>
              不想让任何号经过非官方接口时的办法；锁推的号小号看不到它的列表，不愿让它自己的号去采集的话也用这个。X 上打开“设置 → 你的账号 → 下载数据归档”，一两天后能下载 zip；只在浏览器里读出关注者和正在关注的 ID 列表上传，私信等内容不离开浏览器。归档要手动申请，两份之间隔得久，中间关注了又取关的人看不到。
            </span>
          </li>
        </ol>
        <button type="button" className="x-solid-button" onClick={startTracking}>
          追踪账号
        </button>
      </section>
    </>
  );
}
