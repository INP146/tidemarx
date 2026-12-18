/**
 * Tidemarx 的标志：一段脉搏折线，骤降那一笔照 X 标志那一捺画成空心的平行带。
 *
 * 形状关于平线中点 (12, FLAT_Y) 中心对称：回升那一笔由上升那一笔转 180° 得出，带子经过这个中心。
 *
 * 形状由几何算出：先定几条中心线（平线、上升、回升、带子），按粗细平移出各条边，
 * 边的交点就是轮廓的顶点（拐角是尖的），带子的空心用 evenodd 挖掉。
 * 最后按轮廓的范围定 viewBox，所以改粗细不会让尖角被切掉。
 *
 * 不依赖 DOM 和 React：页面里的 `Logo`（logo.tsx）、favicon（vite.config.ts 生成）和 README 的横幅
 * （`docs/images/banner-{light,dark}.svg`，由 `logoShape.test.ts` 核对）都从这里取形状。
 */

/** 线条粗细（平线、上升、回升，以及带子两侧的线，一样粗）。单位是下面中心线所在的约 24 宽的网格。 */
const LINE = 2.0;
/** 带子中间空心的宽度（垂直于带子量）。 */
const GAP = 1.6;
/** 横向拉宽的比例：中心线的 x 以 12 为中心乘上它，再按粗细平移出边，所以斜线的粗细不受影响。1 是不拉。 */
const STRETCH = 1.1;

/** 中心线：平线的高度、平线和上升线的拐点、上升线朝向的点、带子的斜率（每往下 1 往右多少）。 */
const FLAT_Y = 11;
const LEFT = [4.5, FLAT_Y] as const;
const PEAK_DIR = [11, 2] as const;
/** 中心对称：回升线的拐点和起点是上升线那两个点关于 (12, FLAT_Y) 的对称点，带子经过中心。 */
const mirror = (q: readonly [number, number]) => [24 - q[0], 2 * FLAT_Y - q[1]] as const;
const RIGHT = mirror(LEFT);
const RISE = mirror(PEAK_DIR);
const BAND_AT = { x: 12, y: FLAT_Y, slope: 0.22 };
/** 平线两端的 x。 */
const FLAT_START = 1;
const FLAT_END = 23;

type Point = readonly [number, number];
type Line = { p: Point; d: Point };

const unit = (x: number, y: number): Point => {
  const l = Math.hypot(x, y);
  return [x / l, y / l];
};

/** 过点 p、方向 d 的直线，沿左手法线 (dy, -dx) 平移 off。 */
const line = (p: Point, d: Point, off: number): Line => ({ p: [p[0] + d[1] * off, p[1] - d[0] * off], d });

const meet = (a: Line, b: Line): Point => {
  const den = a.d[0] * b.d[1] - a.d[1] * b.d[0];
  const s = ((b.p[0] - a.p[0]) * b.d[1] - (b.p[1] - a.p[1]) * b.d[0]) / den;
  return [a.p[0] + a.d[0] * s, a.p[1] + a.d[1] * s];
};

/** flatEnd：平线右端的 x（拉宽之前的网格坐标），横幅把它往右延长。 */
function shape(lineWidth: number, gap: number, stretch: number, flatEnd = FLAT_END) {
  const sx = (x: number) => 12 + (x - 12) * stretch;
  const at = (q: readonly [number, number]): Point => [sx(q[0]), q[1]];
  const LEFT_TURN = at(LEFT), UP_TOWARD = at(PEAK_DIR), RIGHT_TURN = at(RIGHT), RISE_FROM = at(RISE);
  const BAND = { x: sx(BAND_AT.x), y: BAND_AT.y, slope: BAND_AT.slope * stretch };
  const X_START = sx(FLAT_START), X_END = sx(flatEnd);
  const w = lineWidth / 2;
  const band = lineWidth + gap / 2; // 带子中心线到外侧边
  const up = unit(UP_TOWARD[0] - LEFT_TURN[0], UP_TOWARD[1] - LEFT_TURN[1]); // 往右上
  const rise = unit(RIGHT_TURN[0] - RISE_FROM[0], RIGHT_TURN[1] - RISE_FROM[1]); // 往右上
  const down = unit(BAND.slope, 1); // 往右下
  const flat: Point = [1, 0];
  const bandAt: Point = [BAND.x, BAND.y];
  const vertical = (x: number): Line => ({ p: [x, 0], d: [0, 1] });

  // 往右上的线，左手法线指向左上；往右下的线，左手法线指向右；水平线指向上。
  const upHi = line(LEFT_TURN, up, w), upLo = line(LEFT_TURN, up, -w);
  const riseHi = line(RIGHT_TURN, rise, w), riseLo = line(RIGHT_TURN, rise, -w);
  const flatTop = line([0, FLAT_Y], flat, w), flatBottom = line([0, FLAT_Y], flat, -w);
  const outerRight = line(bandAt, down, band), gapRight = line(bandAt, down, gap / 2);
  const gapLeft = line(bandAt, down, -gap / 2), outerLeft = line(bandAt, down, -band);

  const outline = [
    meet(vertical(X_START), flatTop), meet(flatTop, upHi), meet(upHi, outerRight), // 尖顶
    meet(outerRight, riseHi), meet(riseHi, flatTop), meet(vertical(X_END), flatTop),
    meet(vertical(X_END), flatBottom), meet(flatBottom, riseLo), meet(riseLo, outerLeft), // 底部尖角
    meet(outerLeft, upLo), meet(upLo, flatBottom), meet(vertical(X_START), flatBottom),
  ];
  const hole = [meet(gapLeft, upLo), meet(gapRight, upLo), meet(gapRight, riseHi), meet(gapLeft, riseHi)];

  const xs = outline.map((q) => q[0]), ys = outline.map((q) => q[1]);
  const path = (pts: Point[]) => `M${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;
  const d = path(outline) + path(hole);
  // viewBox 取轮廓的范围，补成正方形并居中，四周留 1/24 的边（同 react-icons 的 24 格里画在 1..23）。
  const size = (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 24) / 22;
  const left = (Math.min(...xs) + Math.max(...xs) - size) / 2;
  const top = (Math.min(...ys) + Math.max(...ys) - size) / 2;
  return {
    d,
    viewBox: [left, top, size, size].map((n) => n.toFixed(2)).join(" "),
    bounds: { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
  };
}

/** 标志的形状：path 的 d 和 viewBox。 */
export const logoShape = shape(LINE, GAP, STRETCH);

/**
 * favicon 的 SVG 原文。浏览器标签页不给 favicon 传文字颜色，颜色写死成 styles.css 里 `--text` 的两套值，
 * 跟着系统亮暗切换。
 */
export function faviconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${logoShape.viewBox}"><style>path{fill:#0f1419}@media (prefers-color-scheme:dark){path{fill:#e7e9ea}}</style><path fill-rule="evenodd" d="${logoShape.d}"/></svg>\n`;
}

/** README 横幅：同一个标志，平线右端延伸到这里（拉宽之前的网格坐标；标志本身到 23）。 */
const BANNER_FLAT_END = 255;

/** README 横幅的两套颜色：styles.css 里 `--text` 的亮、暗两套值。 */
export const BANNER_INK = { light: "#0f1419", dark: "#e7e9ea" } as const;

/**
 * README 顶部横幅的 SVG 原文。颜色写死：README 用 `<picture>` 按 GitHub 的主题选 `banner-light.svg`
 * 或 `banner-dark.svg`（SVG 里的媒体查询跟的是系统的亮暗，和 GitHub 的主题可能不一致）。生成的文件在
 * docs/images/，改了形状后由 `TIDEMARX_WRITE_BANNER=1 npx vitest run src/web/logoShape.test.ts` 重写。
 */
export function bannerSvg(theme: keyof typeof BANNER_INK): string {
  const { d, bounds } = shape(LINE, GAP, STRETCH, BANNER_FLAT_END);
  // viewBox 贴着轮廓，四周留一线粗细的边。
  const x0 = bounds.left - LINE, y0 = bounds.top - LINE;
  const viewBox = [x0, y0, bounds.right + LINE - x0, bounds.bottom + LINE - y0].map((n) => n.toFixed(2)).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path fill="${BANNER_INK[theme]}" fill-rule="evenodd" d="${d}"/></svg>\n`;
}
