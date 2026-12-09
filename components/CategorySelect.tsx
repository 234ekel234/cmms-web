"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { STAFF } from "@/lib/rbac";
import { addWorkOrderCategory, useWorkOrderCategories } from "@/lib/workOrderCategories";

type Props = {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  className?: string;
  style?: React.CSSProperties;
};

const NEW = "__new__";

/**
 * The work-order category dropdown: the built-in trades plus the company's own
 * (lib/workOrderCategories.ts). A job may hold a category no longer on the list
 * — one since removed, or copied onto a follow-up — so the current value is
 * always offered rather than silently dropped on the next save.
 *
 * Supervisors and up get "+ New category…" at the bottom: it opens a box in place, adds
 * the name to the company list for every site, and selects it — so a missing
 * trade does not mean leaving a half-filled form for Settings.
 */
export default function CategorySelect({ value, onChange, id, className = "tu-select", style }: Props) {
  const categories = useWorkOrderCategories();
  const { user } = useAuth();
  const canAdd = !!user && STAFF.includes(user.role);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function close() {
    setAdding(false);
    setDraft("");
    setError("");
  }

  async function add() {
    const name = draft.replace(/\s+/g, " ").trim();
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      onChange(await addWorkOrderCategory(name));
      close();
    } catch (err) {
      setError(errorMessage(err, "Couldn't add that category."));
    } finally {
      setBusy(false);
    }
  }

  if (adding) {
    return (
      <div style={style}>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            id={id}
            className="tu-input"
            style={{ flex: 1, minWidth: 0 }}
            value={draft}
            maxLength={40}
            autoFocus
            disabled={busy}
            placeholder="New category name"
            aria-label="New category name"
            onChange={(e) => { setDraft(e.target.value); setError(""); }}
            // Enter adds rather than submitting the work-order form around it.
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); add(); }
              if (e.key === "Escape") { e.preventDefault(); close(); }
            }}
          />
          <button type="button" className="tu-btn-primary tu-btn-sm" onClick={add} disabled={busy || !draft.trim()}>
            {busy ? "Adding…" : "Add"}
          </button>
          <button type="button" className="tu-btn-secondary tu-btn-sm" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
        {error ? (
          <p role="alert" style={{ fontSize: 12, color: "var(--tu-on-danger)", margin: "4px 0 0" }}>{error}</p>
        ) : (
          <p style={{ fontSize: 11.5, color: "var(--tu-text-subtle)", margin: "4px 0 0" }}>
            Added for every site. Remove it later in Settings.
          </p>
        )}
      </div>
    );
  }

  return (
    <select
      id={id}
      className={className}
      style={style}
      value={value}
      onChange={(e) => (e.target.value === NEW ? setAdding(true) : onChange(e.target.value))}
    >
      <option value="">Select category…</option>
      {value && !categories.includes(value) && <option value={value}>{value}</option>}
      {categories.map((c) => (
        <option key={c} value={c}>{c}</option>
      ))}
      {canAdd && <option value={NEW}>+ New category…</option>}
    </select>
  );
}
