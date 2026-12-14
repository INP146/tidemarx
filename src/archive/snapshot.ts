import { ArchiveError } from "./errors";
import { MANIFEST_PATH, parseManifest } from "./manifest";
import { joinRelationParts, parseRelationPart, type RelationKind } from "./relationList";

/** 一次快照：某个账号在某个时刻的 follower / following 列表。和数据源无关，以后的 API、GraphQL 也产出这个结构。 */
export interface Snapshot {
  account: { id: string; username: string; displayName: string };
  /** 快照时间（ISO 8601）。归档里取 manifest 的 generationDate。 */
  takenAt: string;
  /** 越靠前越晚关注。 */
  followers: string[];
  following: string[];
}

/** 按归档内的路径（如 data/manifest.js）读文本，不存在时返回 undefined。zip、目录、测试数据各自实现。 */
export interface ArchiveFiles {
  readText(path: string): Promise<string | undefined>;
}

async function mustRead(files: ArchiveFiles, path: string): Promise<string> {
  const text = await files.readText(path);
  if (text === undefined) throw new ArchiveError("missing-file", `归档里缺少 ${path}`);
  return text;
}

/** 从归档里读出快照：先读 manifest，再按它列出的文件逐个读 follower 和 following。 */
export async function readSnapshot(files: ArchiveFiles): Promise<Snapshot> {
  const manifestText = await files.readText(MANIFEST_PATH);
  if (manifestText === undefined) {
    throw new ArchiveError("not-an-archive", `找不到 ${MANIFEST_PATH}，这不像是 X 的账号数据归档`);
  }
  const manifest = parseManifest(manifestText);

  const readKind = async (kind: RelationKind) => {
    const parts: string[][] = [];
    for (const file of manifest.dataTypes[kind].files) {
      parts.push(parseRelationPart(await mustRead(files, file.fileName), kind, file));
    }
    return joinRelationParts(parts, kind);
  };

  return {
    account: {
      id: manifest.userInfo.accountId,
      username: manifest.userInfo.userName,
      displayName: manifest.userInfo.displayName,
    },
    takenAt: manifest.archiveInfo.generationDate,
    followers: await readKind("follower"),
    following: await readKind("following"),
  };
}
