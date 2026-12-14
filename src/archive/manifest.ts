import { z } from "zod";
import { parseAssignment } from "./assignment";
import { ArchiveError } from "./errors";
import { userIdSchema } from "../shared/userId";

export const MANIFEST_PATH = "data/manifest.js";

const fileSchema = z.object({
  fileName: z.string().min(1),
  globalName: z.string().min(1),
  count: z.string().regex(/^\d+$/).transform(Number),
});

const manifestSchema = z.object({
  userInfo: z.object({
    accountId: userIdSchema,
    userName: z.string().min(1),
    displayName: z.string(),
  }),
  archiveInfo: z.object({
    generationDate: z.iso.datetime(),
    isPartialArchive: z.boolean(),
  }),
  dataTypes: z.object({
    follower: z.object({ files: z.array(fileSchema) }),
    following: z.object({ files: z.array(fileSchema) }),
  }),
});

export type ManifestFile = z.output<typeof fileSchema>;
export type Manifest = z.output<typeof manifestSchema>;

/** 解析 data/manifest.js。只校验我们用到的字段，其他字段（几十种数据类型）不管。 */
export function parseManifest(text: string): Manifest {
  const raw = parseAssignment(text, "__THAR_CONFIG", MANIFEST_PATH);
  const result = manifestSchema.safeParse(raw);
  if (!result.success) {
    throw new ArchiveError("bad-format", `${MANIFEST_PATH} 缺少需要的字段：${z.prettifyError(result.error)}`);
  }
  if (result.data.archiveInfo.isPartialArchive) {
    throw new ArchiveError("partial-archive", "这是一份部分归档（isPartialArchive），暂不支持导入");
  }
  return result.data;
}
