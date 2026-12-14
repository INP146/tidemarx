import { useState } from "react";
import type { AccountSummary, RelationPage } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { Empty, ErrorBox, KIND_LABEL, Loading, Pager, Section, UserRef } from "../components";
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
          <Empty>现在没有 {KIND_LABEL[kind]}。</Empty>
        ) : (
          <Section title={`共 ${formatCount(page.data.total)} 人`} aside="越靠前越晚关注">
            <div className="x-list">
              <div className="x-list-head x-cols-relations">
                <span className="right">#</span>
                <span>用户 ID</span>
                <span className="right">关注发生在</span>
              </div>
              {page.data.items.map((e, i) => (
                <div key={e.userId} className="x-list-row x-cols-relations">
                  <span className="muted num right">{formatCount(page.data.offset + i + 1)}</span>
                  <UserRef accountId={account.id} userId={e.userId} />
                  <span className="x-time right">{formatWindow(e.notBefore, e.notAfter)}</span>
                </div>
              ))}
            </div>
            <Pager offset={offset} pageSize={PAGE_SIZE} total={page.data.total} onChange={setOffset} />
          </Section>
        ))}
    </>
  );
}
