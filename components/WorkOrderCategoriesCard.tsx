"use client";

import { useEffect, useState } from "react";
import api, { errorMessage } from "@/lib/api";
import { resetWorkOrderCategories, type WorkOrderCategories } from "@/lib/workOrderCategories";

const MAX_LENGTH = 40;

/**
 * The company's own work-order categories, added on top of the built-in trades
 * — managers and general managers. One list for every site. Removing one only
 * stops it being offered: jobs already filed under it keep it.
 */
export default function WorkOrderCategoriesCard() {
  const [data, setData] = useState<WorkOrderCategories | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get<WorkOrderCategories>("/work-order-categories")
      .then((res) => { setData(res.data); setAdded(res.data.added); })
      .catch(() => setLoadError("Could not load the categories."));
  }, []);

  const taken = (name: string) =>
    [...(data?.builtIn ?? []), ...added].some((c) => c.toLowerCase() === name.toLowerCase());

  function addDraft() {
    const name = draft.replace(/\s+/g, " ").trim();
    if (!name) return;
    if (name.length > MAX_LENGTH) return setError(`Keep a category under ${MAX_LENGTH} characters.`);
    if (taken(name)) return setError(`"${name}" is already on the list.`);
    setAdded((a) => [...a, name].sort((x, y) => x.localeCompare(y)));
    setDraft("");
    setError("");
    setSaved(false);
  }

  function remove(name: string) {
    setAdded((a) => a.filter((c) => c !== name));
    setSaved(false);
  }

  async function save() {
    setSaving(true);
    setError("");
    try {
      const res = await api.put<WorkOrderCategories>("/work-order-categories", { added });
      setData(res.data);
      setAdded(res.data.added);
      resetWorkOrderCategories();
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(errorMessage(err, "Could not save the categories."));
    } finally {
      setSaving(false);
    }
  }

  const dirty = !!data && JSON.stringify(data.added) !== JSON.stringify(added);

  return (
    <div className="tu-card" style={{ marginTop: 24 }}>
      <div className="tu-card-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <h2 className="tu-card-title">Work Order Categories</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {saved && <span role="status" style={{ fontSize: 13, color: "var(--tu-on-success)", fontWeight: 600 }}>✓ Saved</span>}
          <button
            type="button"
            className="tu-btn-primary"
            onClick={save}
            disabled={!dirty || saving}
            style={{ opacity: !dirty || saving ? 0.5 : 1 }}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>

      <div className="tu-card-pad">
        <p style={{ fontSize: 14, color: "var(--tu-text-body)", marginBottom: 4 }}>
          Add your own categories on top of the built-in trades. They are offered on every site&apos;s
          work order and request forms. Removing one stops it being offered; jobs already filed
          under it keep it.
        </p>
        {data?.updatedAt && (
          <p style={{ fontSize: 12, color: "var(--tu-text-subtle)", marginBottom: 12 }}>
            Last changed {new Date(data.updatedAt).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })}
            {data.updatedByName ? ` by ${data.updatedByName}` : ""}.
          </p>
        )}
        {loadError && <p style={{ fontSize: 13, color: "var(--tu-on-danger)" }}>{loadError}</p>}

        {!data ? (
          !loadError && <div className="tu-skeleton" style={{ height: 120, borderRadius: 8, marginTop: 12 }} />
        ) : (
          <>
            <p className="tu-label" style={{ marginTop: 12 }}>Built in</p>
            <div className="tu-chip-row" style={{ marginBottom: 16 }}>
              {data.builtIn.map((c) => <span key={c} className="tu-chip">{c}</span>)}
            </div>

            <p className="tu-label">Added by your company</p>
            {added.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--tu-text-subtle)", margin: "0 0 12px" }}>None yet.</p>
            ) : (
              <div className="tu-chip-row" style={{ marginBottom: 12 }}>
                {added.map((c) => (
                  <span key={c} className="tu-chip">
                    {c}
                    <button
                      type="button"
                      onClick={() => remove(c)}
                      disabled={saving}
                      aria-label={`Remove ${c}`}
                      style={{ background: "none", border: "none", cursor: "pointer", padding: 0, color: "inherit", lineHeight: 1 }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => { e.preventDefault(); addDraft(); }}
              style={{ display: "flex", gap: 8, flexWrap: "wrap", maxWidth: 480 }}
            >
              <input
                className="tu-input"
                style={{ flex: 1, minWidth: 200 }}
                value={draft}
                maxLength={MAX_LENGTH}
                onChange={(e) => { setDraft(e.target.value); setError(""); }}
                placeholder="e.g. Elevators, Kitchen equipment"
                aria-label="New category"
              />
              <button type="submit" className="tu-btn-secondary" disabled={!draft.trim() || saving}>Add</button>
            </form>
            {error && <p role="alert" style={{ fontSize: 13, color: "var(--tu-on-danger)", marginTop: 8 }}>{error}</p>}
            {dirty && !error && (
              <p style={{ fontSize: 12, color: "var(--tu-text-subtle)", marginTop: 8 }}>Unsaved changes — press Save.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
