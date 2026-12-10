"use client";

/**
 * Picks the rows of a grid checklist: several assets, in the order picked.
 * Filters narrow what is shown, and "Select all shown" ticks it, so "every
 * fire extinguisher in Tower B" is two filters and one click. A floor counts
 * under its building, as everywhere else (`locationScopeIds`).
 */
import { useMemo, useState } from "react";
import { assetMatchesSearch } from "@/lib/assetSearch";
import { locationPath, type AssetLocationRef } from "@/lib/assetLocations";

export type PickableAsset = {
  id: string;
  name: string;
  category: string;
  assetCode?: string | null;
  location?: AssetLocationRef | null;
};

/** Most rows the API accepts on one grid (MAX_GRID_ROWS in backend/helpers/pmGrid.js). */
export const MAX_GRID_ROWS = 100;

const buildingOf = (a: PickableAsset) => (a.location ? a.location.parent ?? { id: a.location.id, name: a.location.name } : null);

export default function GridAssetPicker({
  assets,
  value,
  onChange,
}: {
  assets: PickableAsset[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [building, setBuilding] = useState("");

  const categories = useMemo(() => [...new Set(assets.map((a) => a.category))].sort(), [assets]);
  const buildings = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of assets) {
      const b = buildingOf(a);
      if (b) m.set(b.id, b.name);
    }
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [assets]);

  const shown = assets.filter(
    (a) =>
      (!category || a.category === category) &&
      (!building || buildingOf(a)?.id === building) &&
      assetMatchesSearch({ ...a, location: a.location ?? null }, search)
  );
  const picked = new Set(value);
  const allShownPicked = shown.length > 0 && shown.every((a) => picked.has(a.id));

  function toggle(id: string) {
    onChange(picked.has(id) ? value.filter((v) => v !== id) : [...value, id]);
  }
  function toggleShown() {
    if (allShownPicked) {
      const drop = new Set(shown.map((a) => a.id));
      onChange(value.filter((v) => !drop.has(v)));
    } else {
      onChange([...value, ...shown.filter((a) => !picked.has(a.id)).map((a) => a.id)]);
    }
  }

  const field = "border border-[var(--tu-border)] rounded-lg px-2 py-1.5 text-sm bg-[var(--tu-bg-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--tu-text-brand)]/30";

  return (
    <div>
      <input
        type="text"
        placeholder="Search assets…"
        aria-label="Search assets"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className={`w-full mb-2 ${field}`}
      />
      <div className="flex flex-wrap gap-2 mb-2">
        <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className={`flex-1 min-w-0 ${field}`}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {buildings.length > 0 && (
          <select aria-label="Building" value={building} onChange={(e) => setBuilding(e.target.value)} className={`flex-1 min-w-0 ${field}`}>
            <option value="">All places</option>
            {buildings.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
      </div>
      <div className="flex items-center justify-between text-xs mb-1.5">
        <span className={value.length > MAX_GRID_ROWS ? "text-[var(--tu-on-danger)] font-semibold" : "text-[var(--tu-text-subtle)]"}>
          {value.length} picked{value.length > MAX_GRID_ROWS ? ` — at most ${MAX_GRID_ROWS}` : ""}
        </span>
        <button
          type="button"
          onClick={toggleShown}
          disabled={shown.length === 0}
          className="font-semibold text-[var(--tu-text-brand)] hover:underline disabled:opacity-40 cursor-pointer"
        >
          {allShownPicked ? `Untick the ${shown.length} shown` : `Select all ${shown.length} shown`}
        </button>
      </div>
      <div className="divide-y divide-[var(--tu-border)] max-h-64 overflow-y-auto rounded-lg border border-[var(--tu-border)]">
        {shown.length === 0 && <p className="text-xs text-[var(--tu-text-subtle)] text-center py-4">No assets match.</p>}
        {shown.map((a) => (
          <label key={a.id} className="flex items-start gap-2.5 px-3 py-2 cursor-pointer hover:bg-[var(--tu-bg-secondary)]">
            <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} className="mt-0.5" />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-[var(--tu-text-body)]">
                {a.name}{a.assetCode ? <span className="text-[var(--tu-text-subtle)] font-normal"> · {a.assetCode}</span> : null}
              </span>
              <span className="block text-xs text-[var(--tu-text-subtle)]">
                {a.category}{a.location ? ` · ${locationPath(a.location)}` : ""}
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
