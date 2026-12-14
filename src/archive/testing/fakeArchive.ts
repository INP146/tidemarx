import type { ArchiveFiles } from "../snapshot";

// 合成归档，格式照着真实归档写（`"key" : value`，2 空格缩进，等号两边各一个空格）。
// 真实样例只放在 .local/，这里的 ID 都是编的。

const xJson = (value: unknown) => JSON.stringify(value, null, 2).replace(/^(\s*"(?:[^"\\]|\\.)*"): /gm, "$1 : ");

export interface FakeArchiveOptions {
  accountId?: string;
  generationDate?: string;
  followers?: string[];
  following?: string[];
  /** 每个 part 放几条；不给就全放在 part0。 */
  partSize?: number;
  isPartialArchive?: boolean;
}

/** 返回 归档内路径 → 文件内容。测试可以在交给解析器之前随意改动或删除某个文件。 */
export function fakeArchive(opts: FakeArchiveOptions = {}): Map<string, string> {
  const {
    accountId = "10000000",
    generationDate = "2026-10-30T20:37:33.087Z",
    followers = ["1800000000000000001", "1700000000000000002", "50000005"],
    following = ["1600000000000000003", "1300000000000000004"],
    partSize,
    isPartialArchive = false,
  } = opts;
  const files = new Map<string, string>();
  const dataTypes: Record<string, unknown> = {
    account: { files: [{ fileName: "data/account.js", globalName: "YTD.account.part0", count: "1" }] },
  };

  for (const [kind, ids] of [["follower", followers], ["following", following]] as const) {
    const chunks: string[][] = [];
    const size = partSize ?? Math.max(ids.length, 1);
    for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
    if (chunks.length === 0) chunks.push([]);
    dataTypes[kind] = {
      files: chunks.map((chunk, n) => {
        const fileName = n === 0 ? `data/${kind}.js` : `data/${kind}-part${n}.js`;
        const globalName = `YTD.${kind}.part${n}`;
        const items = chunk.map((id) => ({
          [kind]: { accountId: id, userLink: `https://twitter.com/intent/user?user_id=${id}` },
        }));
        files.set(fileName, `window.${globalName} = ${xJson(items)}`);
        return { fileName, globalName, count: String(chunk.length) };
      }),
    };
  }

  files.set(
    "data/manifest.js",
    `window.__THAR_CONFIG = ${xJson({
      userInfo: { accountId, userName: "somebody", displayName: "Some Body" },
      archiveInfo: {
        sizeBytes: "207222447",
        generationDate,
        isPartialArchive,
        maxPartSizeBytes: "53687091200",
      },
      readmeInfo: { fileName: "data/README.txt", directory: "data/", name: "README.txt" },
      dataTypes,
    })}`,
  );
  return files;
}

export function filesFrom(map: Map<string, string>): ArchiveFiles {
  return { readText: async (path) => map.get(path) };
}
