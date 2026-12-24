import { Link } from "wouter";
import { type CollectRunPage, DATA_KINDS } from "../../../shared/collector";
import { usePolling } from "../../api";
import { Empty, ErrorBox, FilterPills, Header, Loading, Pager } from "../../components";
import { choiceParam, offsetParam, queryChoice, queryOffset, useQuery } from "../../history";
import { ProgressTab } from "./progress";
import { FinishedRun, KIND_NAME } from "./runs";

// 任务中心：“进度”是现在进行到哪了、接下来轮到谁（progress.tsx），“记录”是结束了的每一次采集，失败的可以重试。

const TABS = [
  { id: "progress", href: "/tasks", label: "进度" },
  { id: "history", href: "/tasks/history", label: "记录" },
] as const;

export function TasksPage({ tab }: { tab: (typeof TABS)[number]["id"] }) {
  return (
    <>
      <Header title="任务" subtitle="自动采集和下载" tabsLabel="任务" tabs={TABS.map((t) => ({ ...t, active: t.id === tab }))} />
      {tab === "progress" ? <ProgressTab /> : <HistoryTab />}
    </>
  );
}

const PAGE_SIZE = 50;
const POLL_MS = 15_000;

const KINDS = ["all", ...DATA_KINDS] as const;
const KIND_OPTIONS = KINDS.map((value) => ({ value, label: value === "all" ? "全部" : KIND_NAME[value] }));
const STATES = ["finished", "failed"] as const;
const STATE_OPTIONS = [
  { value: "finished", label: "全部" },
  { value: "failed", label: "失败的" },
] as const;

/** 筛选和翻页在地址里（`?kind=&state=&offset=`）。 */
function HistoryTab() {
  const [query, setQuery] = useQuery();
  const kind = queryChoice(query.get("kind"), KINDS);
  const state = queryChoice(query.get("state"), STATES);
  const offset = queryOffset(query.get("offset"));
  const [runs, reload] = usePolling<CollectRunPage>(`/collector/runs?state=${state}&offset=${offset}&limit=${PAGE_SIZE}${kind === "all" ? "" : `&kind=${kind}`}`, () => POLL_MS);

  return (
    <>
      <div className="x-filters x-task-filters">
        <FilterPills label="类别" value={kind} options={KIND_OPTIONS} onChange={(v) => setQuery({ kind: choiceParam(v, KINDS), offset: undefined })} />
        <FilterPills label="结果" value={state} options={STATE_OPTIONS} onChange={(v) => setQuery({ state: choiceParam(v, STATES), offset: undefined })} />
      </div>
      {runs.status === "loading" && <Loading />}
      {runs.status === "error" && <ErrorBox message={runs.message} />}
      {runs.status === "ok" &&
        (runs.data.total === 0 ? (
          <Empty>
            {kind !== "all" || state !== "finished" ? (
              "没有符合条件的采集记录。"
            ) : (
              <>
                还没有采集记录。在<Link href="/accounts">账号</Link>里打开某个账号的采集后，每一次做完都会出现在这里。
              </>
            )}
          </Empty>
        ) : (
          <>
            <div className="x-runs">
              {runs.data.items.map((r) => (
                <FinishedRun key={r.runId} run={r} reload={reload} />
              ))}
            </div>
            <Pager offset={offset} pageSize={PAGE_SIZE} total={runs.data.total} onChange={(v) => setQuery({ offset: offsetParam(v) })} />
          </>
        ))}
    </>
  );
}
