// 哪些版本应该已经有数据夹具（docs/data-versioning.md“夹具和兜底测试”）。发布脚本的 check 和兜底测试共用，
// 不依赖服务端的其他代码，脚本的类型检查（tsconfig.node.json）也包含它。

/**
 * 迁移链上已发布、并且已经收尾（之后开启了 next 或者又发了一版）的版本。
 * 开发中时末尾是 next，没发布过；刚 prepare 完（末尾是正式版本）时，末尾的版本要到打完 tag、
 * post-release 才有夹具，在这之前它的数据就是这份代码写出的，由兜底测试现写一份核对。两种情况都是去掉末尾。
 */
export function versionsWithFixtures(versions: readonly string[]): string[] {
  return versions.slice(0, -1);
}
