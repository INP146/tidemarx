/** 归档不能导入的原因。message 直接给用户看，所以用中文写清楚是哪个文件、哪里不对。 */
export class ArchiveError extends Error {
  constructor(
    readonly code:
      | "not-an-archive"
      | "partial-archive"
      | "missing-file"
      | "bad-format"
      | "count-mismatch"
      | "duplicate-id",
    message: string,
  ) {
    super(message);
    this.name = "ArchiveError";
  }
}
