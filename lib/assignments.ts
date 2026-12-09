import api from "@/lib/api";
import { skillLabel } from "@/lib/employeeCategories";

/** A roster row as `GET /accounts/:id/employees` sends it, as far as assigning needs. */
export type RosterPerson = {
  id: string;
  name: string;
  position: string | null;
  categories?: string[];
  openWorkOrders?: number;
  occupied?: boolean;
};

export type Assignment = { id?: string; employeeId?: string; employee: { id: string; name: string; position: string | null } };

/** Does this person's trade match the job's category? Custom categories match nobody. */
export function hasSkillFor(person: RosterPerson, category: string | null | undefined): boolean {
  if (!category) return false;
  const want = category.trim().toLowerCase();
  return (person.categories ?? []).some((c) => skillLabel(c).toLowerCase() === want);
}

/**
 * Move a job's assignees to `wanted`, one request per person added or removed —
 * the same calls the single-person buttons make, so the audit lines and the
 * "you've been assigned" notices are unchanged. Carries on past a failure and
 * reports who it could not change, with the assignments that actually landed.
 */
export async function applyAssignments(
  orderId: string,
  current: Assignment[],
  wanted: Iterable<string>,
  nameOf: (id: string) => string,
): Promise<{ assignments: Assignment[]; failed: string[] }> {
  const want = new Set(wanted);
  const have = new Set(current.map((a) => a.employee.id));
  let assignments = [...current];
  const failed: string[] = [];
  for (const id of have) {
    if (want.has(id)) continue;
    try {
      await api.delete(`/work-orders/${orderId}/assignments/${id}`);
      assignments = assignments.filter((a) => a.employee.id !== id);
    } catch {
      failed.push(nameOf(id));
    }
  }
  for (const id of want) {
    if (have.has(id)) continue;
    try {
      assignments.push((await api.post(`/work-orders/${orderId}/assignments`, { employeeId: id })).data);
    } catch {
      failed.push(nameOf(id));
    }
  }
  return { assignments, failed };
}
