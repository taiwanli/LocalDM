/** Pure fixed-row-height virtual window math for large task lists. */

export interface VirtualWindow {
  start: number;
  end: number;
  /** Spacer height above the rendered rows (px). */
  top: number;
  /** Spacer height below the rendered rows (px). */
  bottom: number;
  totalHeight: number;
}

export function computeVirtualWindow(
  itemCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = 6,
): VirtualWindow {
  const count = Math.max(0, Math.floor(itemCount));
  const height = Math.max(1, rowHeight);
  const totalHeight = count * height;
  if (count === 0) return { start: 0, end: 0, top: 0, bottom: 0, totalHeight: 0 };
  const maxScroll = Math.max(0, totalHeight - Math.max(0, viewportHeight));
  const clampedScroll = Math.max(0, Math.min(maxScroll, Number.isFinite(scrollTop) ? scrollTop : 0));
  const visibleStart = Math.floor(clampedScroll / height);
  const visibleCount = Math.max(1, Math.ceil(Math.max(1, viewportHeight) / height));
  const padded = Math.max(0, Math.floor(overscan));
  const start = Math.max(0, visibleStart - padded);
  const end = Math.min(count, visibleStart + visibleCount + padded);
  return {
    start,
    end,
    top: start * height,
    bottom: Math.max(0, totalHeight - end * height),
    totalHeight,
  };
}