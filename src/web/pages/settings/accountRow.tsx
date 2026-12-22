import { Menu } from "@base-ui/react/menu";
import { useState } from "react";
import { FiMoreHorizontal } from "react-icons/fi";
import type { AutoCollect, PostCollect } from "../../../shared/collector";
import { AccountAvatar, AccountName } from "../../profiles";
import { FollowCollect } from "./followCollect";
import { PostSync } from "./postSync";
import type { Sources } from "./schedule";
import { UntrackDialog } from "./untrackDialog";

/** 一个被追踪的账号：下面每一类数据一行，各开各的。 */
export function AccountRow({ auto, posts, reload, ...sources }: Sources & { auto: AutoCollect; posts: PostCollect; reload: () => void }) {
  const { account } = sources;
  const [untracking, setUntracking] = useState(false);
  return (
    <div className="x-auto">
      <div className="x-auto-row">
        <AccountAvatar userId={account.id} name={account.displayName || account.username} />
        <div className="x-auto-copy">
          <AccountName userId={account.id} name={account.displayName || account.username} />
          <span className="muted">@{account.username}</span>
        </div>
        {/* 停止追踪少用，收进菜单，再经确认对话框。什么数据都没有的账号直接删掉，有的留着数据。 */}
        <Menu.Root>
          <Menu.Trigger className="x-icon-button" aria-label={`@${account.username} 的更多操作`}>
            <FiMoreHorizontal />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner className="x-overview-select-positioner" align="end" sideOffset={4}>
              <Menu.Popup className="x-overview-select-popup x-overview-select-list">
                <Menu.Item className="x-overview-select-item x-text-danger" onClick={() => setUntracking(true)}>
                  停止追踪
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      <FollowCollect auto={auto} sources={sources} reload={reload} />
      <PostSync posts={posts} sources={sources} reload={reload} />
      <UntrackDialog
        account={account}
        open={untracking}
        onOpenChange={setUntracking}
        onDone={() => {
          setUntracking(false);
          reload();
        }}
      />
    </div>
  );
}
