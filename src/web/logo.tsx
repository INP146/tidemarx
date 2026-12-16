import { logoShape } from "./logoShape";

/** 标志（形状和可调的粗细见 logoShape.ts）。大小和颜色跟随文字，同 react-icons。 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox={logoShape.viewBox} width="1em" height="1em" fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d={logoShape.d} />
    </svg>
  );
}
