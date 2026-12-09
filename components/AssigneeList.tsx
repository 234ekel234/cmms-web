"use client";

import { useMemo, useState } from "react";
import { hasSkillFor, type RosterPerson } from "@/lib/assignments";

type Props = {
  people: RosterPerson[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** The job's category: people with that trade are listed first and tagged. */
  category?: string | null;
  disabled?: boolean;
  label?: string;
};

/**
 * Tick everyone who is doing a job, in one list. Shared by the new work order
 * form, Accept & assign, and the assign picker on the queue pane and the full
 * record, so picking a crew works the same everywhere.
 *
 * People whose trade matches the job's category come first, and each row shows
 * how many open jobs the person already holds, so spreading work is a glance
 * rather than a trip to the roster. A search box appears once the roster is long
 * enough to need one; ticked people stay visible whatever is typed.
 */
export default function AssigneeList({ people, selected, onToggle, category, disabled, label = "Assign to" }: Props) {
  const [query, setQuery] = useState("");

  const sorted = useMemo(() => {
    const rank = (p: RosterPerson) => (hasSkillFor(p, category) ? 0 : 1);
    return [...people].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [people, category]);

  const q = query.trim().toLowerCase();
  const shown = q
    ? sorted.filter((p) => selected.has(p.id) || p.name.toLowerCase().includes(q) || (p.position ?? "").toLowerCase().includes(q))
    : sorted;

  return (
    <div className="tu-assignee-list">
      {people.length > 6 && (
        <input
          type="search"
          className="tu-input"
          placeholder="Search name or position…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search the roster"
        />
      )}
      <ul className="tu-accept-assign-list" aria-label={label}>
        {shown.map((p) => {
          const match = hasSkillFor(p, category);
          return (
            <li key={p.id}>
              <label>
                <input type="checkbox" checked={selected.has(p.id)} onChange={() => onToggle(p.id)} disabled={disabled} />
                <span>{p.name}</span>
                {match && <span className="tu-assignee-skill">{category}</span>}
                <span className="tu-accept-assign-pos">
                  {[
                    p.position,
                    p.occupied ? "working now" : null,
                    p.openWorkOrders != null ? `${p.openWorkOrders} open` : null,
                  ].filter(Boolean).join(" · ")}
                </span>
              </label>
            </li>
          );
        })}
        {shown.length === 0 && <li className="tu-detail-hint" style={{ padding: "6px 8px" }}>Nobody matches.</li>}
      </ul>
      {selected.size > 0 && (
        <p className="tu-assignee-count">{selected.size} {selected.size === 1 ? "person" : "people"} picked</p>
      )}
    </div>
  );
}
