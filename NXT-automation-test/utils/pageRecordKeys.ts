/**
 * Pagination "forward and back restores the same records" comparison - package P3, Shape B.
 *
 * This suite runs `fullyParallel` against ONE shared, live app, and every multi-page grid this
 * backs is sorted with the newest record first (ID-descending, or an equivalent newest-first
 * default). So a sibling scenario inserting a record between the first read of page 1 and the
 * return read pushes the TAIL of the original page 1 onto what is now page 2 - a concurrent
 * insert, not a pagination bug. Exact equality of the two reads would fail against a fully
 * correct app, which is exactly the reason CLAUDE.md's ascending/descending sample comparison
 * (ClinicPage.getSortedClinicIds / the "descending reverses ascending" check) is intersection-only
 * rather than exact. This module gives every page object the same tolerant comparison instead of
 * eight separate reimplementations of it: assert every SURVIVING key (one still present on the
 * re-read) keeps its original relative order, and report how many were pushed off rather than
 * treating any loss as a failure.
 *
 * THE RESIDUAL, stated so nobody mistakes this for an exact check: because any number of missing
 * keys is tolerated, a pagination bug that dropped SOME of page 1 while leaving the rest in order
 * would pass. Only total loss and reordering are caught. That bound is deliberately loose - the
 * tighter version is to allow at most as many missing keys as records were inserted (the footer
 * total's delta between the two reads), which costs a second footer read per scenario. It was
 * judged not worth it because the realistic failure modes (Back does nothing, Back shows page 2,
 * Back reshuffles) all trip the two checks that ARE made. If a partial-loss defect ever turns up,
 * the footer-delta bound is the fix, not a stricter equality.
 */

export interface PageRestoreResult {
  /** How many of the original `before` keys are still present in `after`. */
  survivingCount: number;
  /** How many of the original `before` keys are no longer present - tolerated, a concurrent insert can push the tail of page 1 onto page 2. */
  missingCount: number;
  /** Whether the surviving keys still appear in `after` in the same relative order they had in `before`. */
  orderPreserved: boolean;
}

/**
 * Compares a page-1 snapshot taken before navigating away (`before`) against the same page
 * re-read after navigating forward and back (`after`).
 */
export function compareRestoredPage(before: readonly string[], after: readonly string[]): PageRestoreResult {
  const afterSet = new Set(after);
  const beforeSet = new Set(before);
  const survivingInBeforeOrder = before.filter((id) => afterSet.has(id));
  const survivingInAfterOrder = after.filter((id) => beforeSet.has(id));
  const orderPreserved = survivingInBeforeOrder.join('|') === survivingInAfterOrder.join('|');
  return {
    survivingCount: survivingInBeforeOrder.length,
    missingCount: before.length - survivingInBeforeOrder.length,
    orderPreserved,
  };
}

/**
 * Whether two page snapshots are genuinely different record sets - the "page 2 differs from page
 * 1" half of Shape B. `false` would mean Next didn't actually change the page (or a size-1 grid
 * that has nothing else to show), which is the failure this exists to catch.
 */
export function pagesDiffer(page1: readonly string[], page2: readonly string[]): boolean {
  if (page1.length === 0 || page2.length === 0) return page1.length !== page2.length;
  const page1Set = new Set(page1);
  return page2.some((id) => !page1Set.has(id));
}
