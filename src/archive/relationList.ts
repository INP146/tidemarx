import { parseAssignment } from "./assignment";
import { ArchiveError } from "./errors";
import type { ManifestFile } from "./manifest";
import type { RelationKind } from "../shared/snapshot";
import { isUserId } from "../shared/userId";

/**
 * 解析 follower.js / following.js 的一个 part，返回 ID 列表，保持文件里的顺序（越靠前越晚关注）。
 * 条数必须和 manifest 里写的一致。
 */
export function parseRelationPart(text: string, kind: RelationKind, file: ManifestFile): string[] {
  const raw = parseAssignment(text, file.globalName, file.fileName);
  if (!Array.isArray(raw)) throw new ArchiveError("bad-format", `${file.fileName} 的内容不是数组`);
  const ids = raw.map((item: unknown, i) => {
    const id = (item as Record<string, { accountId?: unknown } | undefined> | null)?.[kind]?.accountId;
    if (!isUserId(id)) {
      throw new ArchiveError("bad-format", `${file.fileName} 第 ${i + 1} 条没有合法的 ${kind}.accountId`);
    }
    return id;
  });
  if (ids.length !== file.count) {
    throw new ArchiveError(
      "count-mismatch",
      `${file.fileName} 有 ${ids.length} 条，manifest 里写的是 ${file.count} 条（文件是否被改过？）`,
    );
  }
  return ids;
}

/** 多个 part 按 manifest 里列出的顺序首尾相接；同一个 ID 出现两次就拒绝。 */
export function joinRelationParts(parts: string[][], kind: RelationKind): string[] {
  const all = parts.flat();
  const seen = new Set<string>();
  for (const id of all) {
    if (seen.has(id)) throw new ArchiveError("duplicate-id", `${kind} 列表里 ${id} 出现了不止一次`);
    seen.add(id);
  }
  return all;
}
