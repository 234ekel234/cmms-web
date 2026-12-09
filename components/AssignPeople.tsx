"use client";

import { useEffect, useState } from "react";
import api from "@/lib/api";
import AssigneeList from "@/components/AssigneeList";
import { applyAssignments, type Assignment, type RosterPerson } from "@/lib/assignments";

type Props = {
  order: { id: string; accountId: string; category?: string | null; assignments: Assignment[] };
  onSaved: (assignments: Assignment[]) => void;
  onCancel: () => void;
};

/**
 * Change who is on a job in one go: everyone already assigned starts ticked,
 * tick or untick as many as needed, then Save. Replaced a dropdown that took one
 * person per open — a crew of four was four round trips through the picker.
 */
export default function AssignPeople({ order, onSaved, onCancel }: Props) {
  const [people, setPeople] = useState<RosterPerson[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(order.assignments.map((a) => a.employee.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    api.get<RosterPerson[]>(`/accounts/${order.accountId}/employees`)
      .then((res) => { if (live) setPeople(res.data); })
      .catch(() => { if (live) setError("Couldn't load the roster."); });
    return () => { live = false; };
  }, [order.accountId]);

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const current = new Set(order.assignments.map((a) => a.employee.id));
  const adding = [...picked].filter((id) => !current.has(id)).length;
  const removing = [...current].filter((id) => !picked.has(id)).length;

  // Someone assigned who has since left the site's roster stays listed, so
  // unticking them is possible and saving does not quietly drop them.
  const roster: RosterPerson[] = people
    ? [
        ...people,
        ...order.assignments
          .filter((a) => !people.some((p) => p.id === a.employee.id))
          .map((a) => ({ ...a.employee })),
      ]
    : [];

  async function save() {
    if (busy || (adding === 0 && removing === 0)) return onCancel();
    setBusy(true);
    setError("");
    const nameOf = (id: string) => roster.find((p) => p.id === id)?.name ?? "someone";
    const { assignments, failed } = await applyAssignments(order.id, order.assignments, picked, nameOf);
    setBusy(false);
    if (failed.length === 0) return onSaved(assignments);
    onSaved(assignments);
    setError(`Couldn't change ${failed.join(", ")}. The rest were saved.`);
  }

  const summary = [adding ? `add ${adding}` : null, removing ? `remove ${removing}` : null].filter(Boolean).join(", ");

  return (
    <div className="tu-accept-assign" role="group" aria-label="Assign people">
      {people === null && !error && <div className="tu-skeleton" style={{ height: 64, borderRadius: 8 }} />}
      {people && roster.length === 0 && (
        <p className="tu-detail-hint">Nobody on this site&apos;s roster to assign.</p>
      )}
      {roster.length > 0 && (
        <AssigneeList people={roster} selected={picked} onToggle={toggle} category={order.category} disabled={busy} />
      )}
      {error && <p className="tu-danger-text" role="alert" style={{ fontSize: 12.5 }}>{error}</p>}
      <div className="tu-detail-actions">
        <button type="button" className="tu-sheet-action tu-sheet-action-neutral" onClick={onCancel} disabled={busy}>
          {error ? "Close" : "Cancel"}
        </button>
        <button
          type="button"
          className="tu-sheet-action tu-sheet-action-brand"
          onClick={save}
          disabled={busy || (adding === 0 && removing === 0)}
        >
          {busy ? "Saving…" : summary ? `Save (${summary})` : "Save"}
        </button>
      </div>
    </div>
  );
}
