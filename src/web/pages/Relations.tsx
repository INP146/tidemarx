import { useState } from "react";
import type { AccountSummary, RelationPage } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { Empty, ErrorBox, KIND_LABEL, Loading, Pager, Panel, UserRef } from "../components";
import { formatCount, formatWindow } from "../format";
import { AccountHeader } from "./Overview";

const PAGE_SIZE = 100;

/** 当前的 follower 或 following 列表，越靠前越晚关注，服务端分页。 */
export function RelationsPage({ account, kind }: { account: AccountSummary; kind: RelationKind }) {
  const [offset, setOffset] = useState(0);
  const page = useApi<RelationPage>(`/accounts/${account.id}/relations/${kind}?offset=${offset}&limit=${PAGE_SIZE}`);

  return (
    <>
      <AccountHeader account={account} section={KIND_LABEL[kind]} />
      {page.status === "loading" && <Loading />}
      {page.status === "error" && <ErrorBox message={page.message} />}
      {page.status === "ok" &&
        (page.data.total === 0 ? (
          <Panel>
            <Empty>现在没有 {KIND_LABEL[kind]}。</Empty>
          </Panel>
        ) : (
          <Panel
            flush
            title={`共 ${formatCount(page.data.total)} 人`}
            aside={<span className="muted">越靠前越晚关注</span>}
          >
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th className="right index-col">#</th>
                    <th>用户 ID</th>
                    <th className="right">关注发生在</th>
                  </tr>
                </thead>
                <tbody>
                  {page.data.items.map((e, i) => (
                    <tr key={e.userId}>
                      <td className="right num muted index-col">{formatCount(page.data.offset + i + 1)}</td>
                      <td>
                        <UserRef accountId={account.id} userId={e.userId} />
                      </td>
                      <td className="right muted nowrap">{formatWindow(e.notBefore, e.notAfter)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager offset={offset} pageSize={PAGE_SIZE} total={page.data.total} onChange={setOffset} />
          </Panel>
        ))}
    </>
  );
}
