/**
 * Grid checklists on the client — the mirror of `backend/helpers/pmGrid.js`.
 *
 * A grid checklist covers several assets: each round answers every question
 * for every asset, so an answer is a *cell*, keyed by question and asset. An
 * ordinary checklist is the one-row case, with no asset, and its key is the
 * question alone — so one set of rules serves both.
 */

/** The key of one answer: the question, plus the asset on a grid. */
export function cellKey(itemId: string, assetId?: string | null): string {
  return assetId ? `${itemId}:${assetId}` : itemId;
}

export type GridRow = {
  /** Null for the single row of an ordinary checklist. */
  assetId: string | null;
  name: string;
  assetCode?: string | null;
  /**
   * Whether a round must answer this row: a current, unarchived row of the grid.
   * A row removed (or archived) since a round was filed is still shown with its
   * answers, but nothing more is asked of it.
   */
  required: boolean;
};

type GridAssetRow = { assetId: string; asset: { name: string; assetCode?: string | null; archivedAt?: string | null } };
type AnsweredCell = { assetId?: string | null; asset?: { id: string; name: string; assetCode?: string | null } | null };

/**
 * The rows a round shows, in grid order: the grid's current assets, then any
 * asset the round already holds answers for that is no longer one of them.
 * An ordinary checklist gets its one row.
 */
export function gridRows(gridAssets: GridAssetRow[] | undefined, answered: AnsweredCell[] = []): GridRow[] {
  const rows: GridRow[] = (gridAssets ?? []).map((r) => ({
    assetId: r.assetId, name: r.asset.name, assetCode: r.asset.assetCode ?? null, required: !r.asset.archivedAt,
  }));
  const seen = new Set(rows.map((r) => r.assetId));
  for (const c of answered) {
    if (c.assetId && !seen.has(c.assetId)) {
      seen.add(c.assetId);
      rows.push({ assetId: c.assetId, name: c.asset?.name ?? "Removed asset", assetCode: c.asset?.assetCode ?? null, required: false });
    }
  }
  if (rows.length === 0) return [{ assetId: null, name: "", required: true }];
  return rows;
}
