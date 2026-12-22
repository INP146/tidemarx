import type { PostThread } from "../../shared/api";
import { useApi } from "../api";
import { Empty, ErrorBox, Header, Loading } from "../components";
import { PostCell, PostDetail, xPostUrl } from "../posts";

/** 一条帖子：上面是它回复的一串，下面是对它的回复，都只有存下来的。 */
export function PostPage({ postId }: { postId: string }) {
  const thread = useApi<PostThread>(`/posts/${postId}`);
  return (
    <>
      <Header title="帖子" back="/" />
      {thread.status === "loading" && <Loading />}
      {thread.status === "error" && (
        <>
          <ErrorBox message={thread.message} />
          <Empty>
            <a className="x-link" href={xPostUrl(postId)} target="_blank" rel="noreferrer">
              去 X 上看
            </a>
          </Empty>
        </>
      )}
      {thread.status === "ok" && <Thread thread={thread.data} />}
    </>
  );
}

function Thread({ thread: { post, above, replies } }: { thread: PostThread }) {
  const first = above[0] ?? post;
  return (
    <>
      {first.replyTo?.postId && (
        <div className="x-post-gone x-post-above">
          再往上的帖子没有存下来。
          <a href={xPostUrl(first.replyTo.postId)} target="_blank" rel="noreferrer">
            去 X 上看
          </a>
        </div>
      )}
      {above.map((p) => (
        <PostCell key={p.id} post={p} line />
      ))}
      <PostDetail post={post} />
      {replies.map((p) => (
        <PostCell key={p.id} post={p} />
      ))}
    </>
  );
}
