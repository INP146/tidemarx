import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BANNER_INK, bannerSvg } from "./logoShape";

const images = path.resolve(import.meta.dirname, "../../docs/images");

describe("README 的横幅", () => {
  // 横幅是生成出来的文件（GitHub 的 README 只能引用仓库里的文件），形状只在 logoShape.ts 算一次。
  for (const theme of Object.keys(BANNER_INK) as (keyof typeof BANNER_INK)[]) {
    it(`banner-${theme}.svg 和标志的形状一致`, () => {
      const file = path.join(images, `banner-${theme}.svg`);
      if (process.env.TIDEMARX_WRITE_BANNER) fs.writeFileSync(file, bannerSvg(theme));
      expect(fs.readFileSync(file, "utf8"), "改了标志后执行 TIDEMARX_WRITE_BANNER=1 npx vitest run src/web/logoShape.test.ts").toBe(bannerSvg(theme));
    });
  }
});
