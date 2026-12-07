/**
 * Where a page of a list starts and ends among `total` (1-based, inclusive),
 * for the list kit's pager ("101 - 120 of 120"). Dependency-free so it is
 * testable without a DOM.
 */
export function pageRange(page: number, perPage: number, shown: number, total: number): { start: number; end: number } {
  if (total <= 0 || shown <= 0) return { start: 0, end: 0 };
  const start = (page - 1) * perPage + 1;
  return { start, end: Math.min(total, start + shown - 1) };
}
