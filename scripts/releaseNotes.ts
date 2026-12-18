// 发布说明 docs/releases/v<版本>.md 的格式：模板和检查（流程见 docs/release.md“发布说明”）。
// prepare 用模板起草（交给 AI 填写，或者留给人填），AI 写完后和 check --require-notes 用同一套规则检查。
import { isPrerelease } from "../src/server/commands/version";

/** 审阅标记：草稿里总有它，人审阅完删掉，check --require-notes 才能通过。 */
export const TODO = "RELEASE_TODO";
export const REQUIRED_HEADINGS = ["## 主要变更", "## 安装与更新", "## 升级与兼容"] as const;

export const tag = (version: string) => `v${version}`;
export const notesFile = (version: string) => `docs/releases/${tag(version)}.md`;
export const notesTitle = (version: string) => `# tidemarx ${tag(version)} 发布说明`;

/** 某个二级标题下的正文（到下一个二级标题为止）；没有这个标题时是 undefined。 */
export function sectionBody(content: string, heading: string): string | undefined {
  const lines = content.split("\n");
  const start = lines.findIndex((l) => l.trimEnd() === heading);
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

/** 标题和必需的章节（不管 RELEASE_TODO：AI 的草稿总带着它）。 */
export function notesErrors(content: string, version: string): string[] {
  const errors: string[] = [];
  if (!content.startsWith(`${notesTitle(version)}\n`)) errors.push(`发布说明的标题应为“${notesTitle(version)}”`);
  for (const heading of REQUIRED_HEADINGS) {
    if (!sectionBody(content, heading)?.trim()) errors.push(`发布说明缺少或没有填写 ${heading}`);
  }
  return errors;
}

export interface DraftOptions {
  version: string;
  /** 上一个已发布版本；首次发布是 undefined。 */
  previous: string | undefined;
  /** GitHub 仓库 "<所有者>/<仓库名>"。 */
  repository: string;
  /** 起草时的比较基准（--base-tag），默认是上一个版本的 tag。 */
  baseTag?: string | undefined;
  /** 草稿交给 AI 写：顶部多一行审阅提示。 */
  aiReview: boolean;
}

/** 发布说明的模板。“安装与更新”由版本和仓库得出，其余两节留 RELEASE_TODO 待填。 */
export function draftNotes({ version, previous, repository, baseTag, aiReview }: DraftOptions): string {
  const first = previous === undefined && baseTag === undefined;
  const ref = baseTag ?? (previous === undefined ? undefined : tag(previous));
  const changes = first
    ? `${TODO}：填写首个版本的主要功能（导入归档、定时采集、变化记录、概览和列表、安装与后台服务），删除此行。`
    : `${TODO}：填写相对 ${ref} 的主要变更，删除此行。`;
  const upgrade = first
    ? `${TODO}：确认系统要求和数据位置的说明，删除此行。\n\n` +
      "支持 macOS 和 Linux。数据库、采集账号的 cookie、配置和日志都在家目录 `~/.tidemarx`（可以用环境变量 `TIDEMARX_HOME` 换位置），" +
      "以后用 `tidemarx update` 升级，数据保留。"
    : `${TODO}：说明从 ${previous === undefined ? ref : tag(previous)} 升级是否涉及数据库迁移、家目录或 \`config.env\` 的变化、命令的变化或回滚限制；` +
      "没有额外操作就保留下面的说明，删除此行。\n\n" +
      "用 `tidemarx update` 升级即可，数据保留。旧版本的程序留在家目录的 `versions/` 里，但升级过的数据库旧版本不一定能打开（不支持带着数据降级）。";
  const prerelease = isPrerelease(version);
  const update = prerelease
    ? `- **从旧版更新**：这是预发布版本，不会成为最新版，\`tidemarx update\` 不带参数不会装到它，要运行 \`tidemarx update --version ${version}\`。装成后台服务的会自动重启，前台运行的要自己重启。`
    : `- **从旧版更新**：运行 \`tidemarx update\`（或 \`tidemarx update --version ${version}\`）。装成后台服务的会自动重启，前台运行的要自己重启。`;
  const basis = first ? "仓库当前的代码和文档" : `${ref} 以来的改动`;
  const review = aiReview ? `\n${TODO}：以下草稿由本地 AI CLI 根据${basis}生成，核对主要变更和升级说明后删除此行及其他待确认标记。\n` : "";
  return `${notesTitle(version)}
${review}
## 主要变更

${changes}

## 安装与更新

Release 附带发布物 \`tidemarx-${version}.tar.gz\`、安装脚本 \`install.sh\` 和校验文件 \`SHA256SUMS\`。支持 macOS 和 Linux（x64、arm64），只需要 \`curl\` 和 \`tar\`，不需要 root。

- **全新安装**：\`curl -fsSL https://github.com/${repository}/releases/download/${tag(version)}/install.sh | sh\`
${update}
- **完整性校验**：安装脚本和 \`tidemarx update\` 会按 \`SHA256SUMS\` 自动核对。手动核对时在同一目录运行 \`shasum -a 256 -c SHA256SUMS\`（Linux 用 \`sha256sum -c SHA256SUMS\`）。

## 升级与兼容

${upgrade}
`;
}
