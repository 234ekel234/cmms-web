import { useEffect, useState } from "react";
import api from "@/lib/api";

// The built-in work-order categories (maintenance trades). The API is the
// authority (backend/helpers/workOrderCategories.js): it adds the company's own
// categories, set by managers at Settings → Work order categories. This copy is
// only what the forms offer until that answer arrives, or if it never does.
export const WORK_ORDER_CATEGORIES = [
  "Electrical",
  "Plumbing",
  "HVAC",
  "Mechanical",
  "Civil / Structural",
  "Carpentry",
  "Cleaning",
  "Painting",
  "Landscaping",
  "Safety / Fire",
  "General",
];

export type WorkOrderCategories = {
  builtIn: string[];
  added: string[];
  /** What a form offers, in order: built-ins, additions, then General. */
  categories: string[];
  updatedAt: string | null;
  updatedByName: string | null;
};

// One request per page load, shared by every form that asks.
let pending: Promise<string[]> | null = null;

export function loadWorkOrderCategories(): Promise<string[]> {
  pending ??= api.get<WorkOrderCategories>("/work-order-categories")
    .then((res) => res.data.categories)
    .catch(() => { pending = null; return WORK_ORDER_CATEGORIES; });
  return pending;
}

/** Forget the cached list — after a manager saves a change. */
export function resetWorkOrderCategories() {
  pending = null;
}

/**
 * Add one category to the company list (managers), from a form's dropdown.
 * Resolves to the name to select — an existing spelling if it was already there.
 */
export async function addWorkOrderCategory(name: string): Promise<string> {
  const res = await api.post<WorkOrderCategories & { name: string }>("/work-order-categories", { name });
  pending = Promise.resolve(res.data.categories);
  window.dispatchEvent(new Event(CHANGED));
  return res.data.name;
}

const CHANGED = "tu:work-order-categories";

/** The categories to offer: the built-ins at once, the full list once loaded. */
export function useWorkOrderCategories(): string[] {
  const [list, setList] = useState<string[]>(WORK_ORDER_CATEGORIES);
  useEffect(() => {
    let live = true;
    const load = () => loadWorkOrderCategories().then((l) => { if (live) setList(l); });
    load();
    // Another dropdown on the page added one: offer it here too.
    window.addEventListener(CHANGED, load);
    return () => { live = false; window.removeEventListener(CHANGED, load); };
  }, []);
  return list;
}
