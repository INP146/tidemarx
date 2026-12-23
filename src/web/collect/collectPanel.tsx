import { Popover } from "@base-ui/react/popover";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { FiX } from "react-icons/fi";
import { Link } from "wouter";
import type { AccountSummary } from "../../shared/api";
import type { CollectorOverview } from "../../shared/collector";
import { type Loaded, useApi, useDataChanged } from "../api";
import { ErrorBox, Loading } from "../components";
import { FollowCollect } from "./followCollect";
import { PostSync } from "./postSync";
import { UntrackDialog } from "./untrackDialog";

const POLL_MS = 3000;

/** 采集的现状。有采集在进行时定时刷新，直到出结果。 */
export function useCollector(): Loaded<CollectorOverview> {
  const [nonce, setNonce] = useState(0);
  const overview = useApi<CollectorOverview>("/collector", nonce);
  const running = overview.status === "ok" && (overview.data.autoCollect.some((a) => a.running) || overview.data.posts.some((p) => p.running !== null));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNonce((n) => n + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [running]);
  return overview;
}

/**
 * 一个被追踪账号的采集设置：点 trigger 弹出的小面板，每一类数据一行，各开各的，最下面是“停止追踪”。
 * 账号列表和详情页共用，是改这些设置的唯一地方（见 docs/architecture.md「前端」）。
 *
 * openOnHover：鼠标悬停就打开，移开就关。里面要填东西，所以在面板里点过、按过键，或者点了 trigger，就固定住，鼠标移开也不关。
 */
export function CollectPanel(props: { account: AccountSummary; trigger: ReactElement; open: boolean; onOpenChange: (open: boolean) => void; openOnHover?: boolean }) {
  const { account, onOpenChange } = props;
  const [untracking, setUntracking] = useState(false);
  const dataChanged = useDataChanged();
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  // 只是悬停打开、还没固定。
  const peeking = useRef(false);
  const pin = () => {
    peeking.current = false;
  };
  const changeOpen = (open: boolean, details: Popover.Root.ChangeEventDetails) => {
    if (open) {
      peeking.current = details.reason === "trigger-hover";
    } else if (details.reason === "trigger-hover" ? !peeking.current : details.reason === "trigger-press" && peeking.current) {
      // 固定以后移开鼠标不关；悬停打开时点 trigger 是固定，不是关上。
      pin();
      details.cancel();
      return;
    }
    onOpenChange(open);
  };
  return (
    <>
      <Popover.Root open={props.open} onOpenChange={changeOpen}>
        <Popover.Trigger render={props.trigger} openOnHover={props.openOnHover} delay={200} closeDelay={200} />
        <Popover.Portal>
          <Popover.Positioner className="x-collect-positioner" side="bottom" align="end" sideOffset={4} collisionPadding={16}>
            <Popover.Popup className="x-collect-popup" onPointerDown={pin} onKeyDown={pin}>
              <div className="x-collect-head">
                <Popover.Title className="x-collect-title">采集 @{account.username}</Popover.Title>
                <Popover.Close className="x-icon-button" aria-label="关闭">
                  <FiX />
                </Popover.Close>
              </div>
              <PanelBody account={account} />
              <div className="x-collect-foot">
                <Link href="/settings" className="x-link">
                  管理采集账号
                </Link>
                {/* 先收起面板，再由确认对话框接手。 */}
                <button
                  type="button"
                  className="x-link-button x-text-danger"
                  onClick={() => {
                    close();
                    setUntracking(true);
                  }}
                >
                  停止追踪
                </button>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <UntrackDialog
        account={account}
        open={untracking}
        onOpenChange={setUntracking}
        onDone={() => {
          setUntracking(false);
          dataChanged();
        }}
      />
    </>
  );
}

/** 面板打开时才挂载，才去取采集的现状。 */
function PanelBody({ account }: { account: AccountSummary }) {
  const overview = useCollector();
  // 打开、关闭、确认试跑都会影响别处显示的东西（账号的概况、有没有首页），全站一起刷新，面板自己也在内。
  const reload = useDataChanged();
  if (overview.status === "loading") return <Loading />;
  if (overview.status === "error") return <ErrorBox message={overview.message} />;
  const { autoCollect, posts, postGroups, logins, worker } = overview.data;
  const auto = autoCollect.find((x) => x.accountId === account.id);
  const post = posts.find((x) => x.accountId === account.id);
  if (!auto || !post) return <ErrorBox message="没有在追踪这个账号" />;
  const sources = {
    account,
    login: logins.find((l) => l.role.kind === "self" && l.role.accountId === account.id),
    alts: logins.filter((l) => l.role.kind === "alt"),
    workerUp: worker.status === "ok",
  };
  return (
    <>
      <FollowCollect auto={auto} sources={sources} reload={reload} />
      <PostSync posts={post} group={postGroups.find((g) => g.id === post.groupId)} sources={sources} reload={reload} />
      <details className="x-help">
        <summary>这些是什么</summary>
        <p>
          <strong>关注</strong>：定时拉关注者和关注列表，和上一次快照比对。第一次先试跑、只比对不写入，你确认结果后才开始。关闭时只能靠手动导入归档，两份之间关注了又取关的人看不到。
        </p>
        <p>
          <strong>帖子</strong>：几个小时一轮，存下新的帖子，被引用、转发的原帖也存。图片和视频默认下载到这台机器上，X 上删了也还在；视频很占空间，不想要可以关掉。
        </p>
        <p>
          <strong>用哪个号</strong>：默认用小号拉，被追踪的账号自己不发任何请求。小号看不到锁推账号，锁推账号要改成用它自己的号（遇到锁推时这次会跳过）。
        </p>
      </details>
    </>
  );
}
