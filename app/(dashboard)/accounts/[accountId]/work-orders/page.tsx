"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import api, { getServerClockOffset } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import WorkOrderCalendar from "@/components/WorkOrderCalendar";
import StatusPipeline from "@/components/StatusPipeline";
import CategorySelect from "@/components/CategorySelect";
import AssigneeList from "@/components/AssigneeList";
import ReportPhotoPicker from "@/components/ReportPhotoPicker";
import { shrinkPhoto } from "@/lib/reportPhotos";
import type { RosterPerson } from "@/lib/assignments";
import EmptyState from "@/components/EmptyState";
import WorkOrderFilters from "@/components/WorkOrderFilters";
import WorkOrderQueue from "@/components/WorkOrderQueue";
import WorkOrderDetailPanel, { type PanelPatch } from "@/components/WorkOrderDetailPanel";
import PrintListButton from "@/components/print/PrintListButton";
import PauseTimerDialog, { type TimerResult } from "@/components/PauseTimerDialog";
import ReasonDialog from "@/components/ReasonDialog";
import { defaultDueHint } from "@/lib/dueDates";
import { STAFF_TRANSITIONS, awaitingClient, rejectionHint, rejectWords, awaitingReview, isClosed, isOverdue, matchesFlag, passesFilters, signOffCue, transitionLabel, triageRank, type StageFacts, type WorkOrderFlag, workOrderRef, isCancellation } from "@/lib/workOrders";
import { canManage, canWorkOnJob } from "@/lib/rbac";
import { workOrderStatusFor } from "@/lib/statuses";
import { startLoad } from "@/lib/startLoad";
import { readRaiseDraft, type RaiseLink } from "@/lib/linkedWorkOrders";
import DuplicateHint from "@/components/DuplicateHint";
import WorkLocationSelect, { placeForAsset } from "@/components/WorkLocationSelect";
import type { AssetLocationRef } from "@/lib/assetLocations";

type WorkOrderStatus = "REQUESTED" | "PENDING" | "IN_PROGRESS" | "ON_HOLD" | "COMPLETED" | "APPROVED" | "REJECTED";
type WorkOrderPriority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

// Overdue and awaiting-sign-off used to sit in this union alongside the real
// statuses, which is what made them mutually exclusive with them: choosing a
// status meant giving up the overdue view, so "overdue *and* in progress" could
// not be asked. They are their own axis now — see WorkOrderFlag in
// lib/workOrders.ts — and the status axis holds nothing but statuses.

// StageFacts: why the clock stopped and when sign-off closes itself — the queue's stage line.
type WorkOrder = StageFacts & {
  id: string;
  location?: AssetLocationRef | null;
  number: number;
  title: string;
  description: string | null;
  status: WorkOrderStatus;
  priority: WorkOrderPriority;
  category: string | null;
  dueDate: string | null;
  isSpecialProject: boolean;
  type: "INTERNAL" | "EXTERNAL";
  estimatedMinutes: number | null;
  actualSeconds: number;
  timerStartedAt: string | null;
  createdAt: string;
  asset: { id: string; name: string } | null;
  // `position` and `accountId` come back from the API and were simply not
  // declared here. Both are needed by the shared queue and detail panel.
  assignments: { employeeId?: string; employee: { id: string; name: string; position: string | null } }[];
  accountId: string;
  checklistItems: { id: string; isDone: boolean }[];
  acceptedAt?: string | null;
};

type AccountEmployee = RosterPerson;

const PRIORITY_CONFIG: Record<WorkOrderPriority, { label: string; cls: string }> = {
  LOW:      { label: "Low",      cls: "tu-badge tu-badge-neutral" },
  MEDIUM:   { label: "Medium",   cls: "tu-badge tu-badge-brand" },
  HIGH:     { label: "High",     cls: "tu-badge tu-badge-warning" },
  CRITICAL: { label: "Critical", cls: "tu-badge tu-badge-danger" },
};

const STATUS_ORDER: WorkOrderStatus[] = ["REQUESTED", "PENDING", "IN_PROGRESS", "ON_HOLD", "COMPLETED", "APPROVED", "REJECTED"];

// Highest first, so Critical rises to the top of a priority-based sort.
const PRIORITY_RANK: Record<WorkOrderPriority, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

type SortKey = "SMART" | "STATUS" | "NEWEST" | "DUE_SOON" | "PRIORITY" | "TITLE";
const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "SMART",    label: "Smart (urgency)" },
  { key: "STATUS",   label: "Status"          },
  { key: "NEWEST",   label: "Newest"          },
  { key: "DUE_SOON", label: "Due soonest"     },
  { key: "PRIORITY", label: "Priority"        },
  { key: "TITLE",    label: "Title A–Z"       },
];

// The shared mirror, not a local copy. The copy this replaces was correct; the
// overdue check beside it was not, and having two of them is how that happened.
const isTerminal = (o: WorkOrder) => isClosed(o);

const PIPELINE_STEPS = ["Requested", "Accepted", "In Progress", "Completed", "Verified"];

const EMPTY_FORM = {
  title: "",
  description: "",
  priority: "MEDIUM" as WorkOrderPriority,
  category: "",
  dueDate: "",
  assetId: "",
  locationId: "",
  estHours: "",
  estMinutes: "",
  isSpecialProject: false,
  isBreakdown: false,
  // Who does it, picked on the form (staff only). Assigned after the job is
  // created, through the same route as the Assign button, so the audit lines
  // and "you've been assigned" notices are the usual ones.
  assigneeIds: [] as string[],
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Man-hours as a compact "Nh Nm" string.
function formatHM(minutes: number) {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h && rem) return `${h}h ${rem}m`;
  if (h) return `${h}h`;
  return `${rem}m`;
}

// Live timer display, H:MM:SS.
function formatTimer(totalSeconds: number) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export default function WorkOrdersPage() {
  const params = useParams();
  const accountId = params.accountId as string;
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user } = useAuth();
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [statuses, setStatuses] = useState<Set<WorkOrderStatus>>(() => {
    const raw = searchParams.get("status")?.toUpperCase().split(",").map((x) => x.trim()) ?? [];
    return new Set(STATUS_ORDER.filter((s) => raw.includes(s)));
  });
  const [flags, setFlags] = useState<Set<WorkOrderFlag>>(() => {
    // Old `?status=OVERDUE` links predate the split and still mean the flag.
    const raw = [
      ...(searchParams.get("flag")?.toUpperCase().split(",") ?? []),
      ...(searchParams.get("status")?.toUpperCase().split(",") ?? []),
    ].map((x) => x.trim());
    return new Set((["OVERDUE", "AWAITING", "REVIEW"] as WorkOrderFlag[]).filter((f) => raw.includes(f)));
  });
  // `?location=` arrives from a location's page ("See all work here").
  const [placeFilter, setPlaceFilter] = useState(() => searchParams.get("location") ?? "");
  // The card that just changed. Nothing moves any more — the tabs that used to
  // make it vanish are gone — but a status change still has to *read* as having
  // happened, and a badge quietly swapping colour mid-list does not.
  const [flashId, setFlashId] = useState<string | null>(null);
  // Which order the detail pane is showing, in queue mode.
  const [openId, setOpenId] = useState<string | null>(() => searchParams.get("open"));

  /**
   * Keep the URL describing the view, the way the cross-account list does.
   *
   * This page already *read* `?status=` on mount and never wrote it back, and
   * adding `?open=` beside it would have doubled a half-feature: params that
   * look maintained, are not, and quietly go stale the moment anything changes.
   * Either they describe the view or they should not be read at all — so they
   * describe it. Debounced because `openId` changes on every arrow key.
   */
  useEffect(() => {
    const t = window.setTimeout(() => {
      const q = new URLSearchParams();
      if (statuses.size) q.set("status", [...statuses].join(","));
      if (flags.size) q.set("flag", [...flags].join(","));
      if (openId) q.set("open", openId);
      const qs = q.toString();
      router.replace(
        qs ? `/accounts/${accountId}/work-orders?${qs}` : `/accounts/${accountId}/work-orders`,
        { scroll: false }
      );
    }, 300);
    return () => window.clearTimeout(t);
  }, [statuses, flags, openId, accountId, router]);

  /**
   * The pane hands the changed order back and the queue re-renders it in place.
   * Same contract as the cross-account list — one detail surface, one update
   * path, so the two views cannot disagree about what just happened.
   */
  function applyChange(patch: PanelPatch) {
    setOrders((prev) => prev.map((o) => (o.id === patch.id ? { ...o, ...patch } : o)));
    setFlashId(patch.id);
    window.setTimeout(() => setFlashId((cur) => (cur === patch.id ? null : cur)), 1500);
  }
  const [view, setView] = useState<"work" | "special">("work");
  const [sortKey, setSortKey] = useState<SortKey>("SMART");
  /**
   * Queue is the default here for the same reason it is on the cross-account
   * list: working down a site's outstanding work is the daily job, and the
   * cards are the better shape only when you want to read the whole record of
   * each one rather than act on it.
   */
  const [mode, setMode] = useState<"queue" | "cards" | "calendar">("queue");
  // An `assetId` query param means we arrived from an asset page's "New Work
  // Order" action, so open the form with that asset already selected. A
  // `raise=1` draft means "Raise follow-up" on a job or "Raise work order" on a
  // checklist finding: the form opens filled in and carries the link
  // (lib/linkedWorkOrders.ts). Read once — the URL is rewritten just below.
  const [raised] = useState(() => readRaiseDraft(new URLSearchParams(searchParams.toString())));
  const [link, setLink] = useState<RaiseLink | null>(() => raised?.link ?? null);
  const [showForm, setShowForm] = useState(() => !!searchParams.get("assetId") || !!searchParams.get("locationId") || !!raised);
  const [form, setForm] = useState(() => {
    const f = raised?.fields ?? {};
    return {
      ...EMPTY_FORM,
      title: f.title ?? "",
      description: f.description ?? "",
      priority: (["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(f.priority ?? "") ? f.priority : "MEDIUM") as WorkOrderPriority,
      category: f.category ?? "",
      assetId: f.assetId ?? searchParams.get("assetId") ?? "",
      // Arrived from a location's page ("Report a problem here").
      locationId: searchParams.get("locationId") ?? "",
    };
  });
  const [assets, setAssets] = useState<{ id: string; name: string; location?: AssetLocationRef | null }[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  // The job was created but someone on the form could not be assigned.
  const [createWarning, setCreateWarning] = useState("");
  // Photos picked on the New Work Order form, sent with it; the server makes
  // them the job's first update, so they sit in the thread with who took them
  // and when, as the client request form's do.
  const [formPhotos, setFormPhotos] = useState<File[]>([]);

  // Inline employee assignment (modal opened from a work-order row)
  const [assigningOrder, setAssigningOrder] = useState<WorkOrder | null>(null);
  const [employees, setEmployees] = useState<AccountEmployee[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [assignError, setAssignError] = useState("");
  const [timerBusyId, setTimerBusyId] = useState<string | null>(null);
  // The order whose Pause was pressed — the dialog asks why before stopping it.
  const [pauseTarget, setPauseTarget] = useState<WorkOrder | null>(null);
  // The order being put on hold, while the reason dialog is open.
  const [holdTarget, setHoldTarget] = useState<WorkOrder | null>(null);
  const [rejectTarget, setRejectTarget] = useState<WorkOrder | null>(null);
  const [timerError, setTimerError] = useState<string | null>(null);

  // Ticks once a second so running work-order timers stay live — but only while
  // at least one order is actually IN_PROGRESS with a running timer.
  const [nowTick, setNowTick] = useState(() => Date.now());

  const isClient = user?.role === "CLIENT";
  // Two questions, not one. `canManage` is "may act on this job at all" — a
  // technician may, on the ones they were given, which is the whole queue they
  // can see. `canAssign` is "may decide who does it", which stays with the
  // people who staff the site. Rolling them together is what would put an
  // "+ Assign" button in front of a technician that only ever answers 403.
  const canAct = canWorkOnJob(user?.role);
  const canAssign = canManage(user?.role);
  const isManager = user?.role === "GENERAL_MANAGER" || user?.role === "MANAGER";

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const res = await api.get(`/accounts/${accountId}/work-orders`);
      setOrders(res.data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => startLoad(fetchOrders), [fetchOrders]);

  useEffect(() => {
    const anyRunning = orders.some((o) => o.status === "IN_PROGRESS" && o.timerStartedAt);
    if (!anyRunning) return;
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [orders]);

  useEffect(() => {
    api
      .get(`/accounts/${accountId}/assets`)
      .then((res) => setAssets(res.data))
      .catch(() => setAssets([]));
  }, [accountId]);

  // The form's "Assign to" list needs the roster; the assign modal shares it.
  const loadRoster = useCallback(async (isCancelled: () => boolean) => {
    if (!showForm || !canAssign || employees.length > 0) return;
    try {
      const res = await api.get(`/accounts/${accountId}/employees`);
      if (!isCancelled()) setEmployees(res.data);
    } catch {
      // The form still works without it; the job can be assigned afterwards.
    }
  }, [showForm, canAssign, employees.length, accountId]);
  useEffect(() => startLoad(loadRoster), [loadRoster]);

  async function openAssignModal(order: WorkOrder) {
    setAssigningOrder(order);
    setAssignError("");
    if (employees.length === 0) {
      setEmployeesLoading(true);
      try {
        const res = await api.get(`/accounts/${accountId}/employees`);
        setEmployees(res.data);
      } catch {
        setAssignError("Failed to load employees.");
      } finally {
        setEmployeesLoading(false);
      }
    }
  }

  // Assign on click, unassign on click-again — mirrors the mobile Orders tab.
  async function toggleAssignment(order: WorkOrder, emp: AccountEmployee) {
    if (togglingId) return;
    const assigned = order.assignments.some((a) => a.employeeId === emp.id);
    setTogglingId(emp.id);
    setAssignError("");
    try {
      let assignments: WorkOrder["assignments"];
      if (assigned) {
        await api.delete(`/work-orders/${order.id}/assignments/${emp.id}`);
        assignments = order.assignments.filter((a) => a.employeeId !== emp.id);
      } else {
        const res = await api.post(`/work-orders/${order.id}/assignments`, { employeeId: emp.id });
        assignments = [...order.assignments, res.data];
      }
      const updated = { ...order, assignments };
      setOrders((prev) => prev.map((o) => (o.id === order.id ? updated : o)));
      setAssigningOrder(updated);
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } } };
      setAssignError(e?.response?.data?.error ?? `Failed to ${assigned ? "remove" : "assign"} ${emp.name}.`);
    } finally {
      setTogglingId(null);
    }
  }

  async function createWorkOrder() {
    if (!form.title.trim()) { setFormError("Title is required."); return; }

    const hrs = form.estHours.trim() === "" ? 0 : parseInt(form.estHours, 10);
    const mins = form.estMinutes.trim() === "" ? 0 : parseInt(form.estMinutes, 10);
    if (isNaN(hrs) || isNaN(mins) || hrs < 0 || mins < 0 || mins > 59) {
      setFormError("Enter valid expected hours and minutes (0–59).");
      return;
    }
    const estimatedMinutes = hrs * 60 + mins;

    setFormError("");
    setSaving(true);
    try {
      const details = {
        title: form.title.trim(),
        description: form.description.trim() || null,
        assetId: form.assetId || null,
        // Left out when blank, so the job takes its asset's place (or the
        // place of the job it follows) on the server.
        locationId: form.locationId || undefined,
        priority: form.priority,
        category: form.category.trim() || null,
        dueDate: form.dueDate || null,
        estimatedMinutes: estimatedMinutes > 0 ? estimatedMinutes : null,
        isSpecialProject: form.isSpecialProject,
        isBreakdown: form.isBreakdown,
        ...(link ? { ...link, label: undefined } : {}),
      };
      // With photos, one multipart request: the details as JSON, each picture
      // under `photos`. The server makes them the job's first update — sent with
      // the job because a technician cannot post to a fault report once it exists.
      let payload: FormData | typeof details = details;
      if (formPhotos.length > 0) {
        const body = new FormData();
        body.append("data", JSON.stringify(details));
        for (const p of await Promise.all(formPhotos.map(shrinkPhoto))) body.append("photos", p, p.name);
        payload = body;
      }
      const res = await api.post(`/accounts/${accountId}/work-orders`, payload);
      // The create response includes `asset` only, so the relations the card
      // renders have to be defaulted rather than left undefined — a brand new
      // order genuinely has neither, but the card still reads `.length`.
      const assignments: WorkOrder["assignments"] = [];
      const failed: string[] = [];
      for (const employeeId of form.assigneeIds) {
        try {
          assignments.push((await api.post(`/work-orders/${res.data.id}/assignments`, { employeeId })).data);
        } catch {
          failed.push(employees.find((e) => e.id === employeeId)?.name ?? "someone");
        }
      }
      const warnings: string[] = [];
      if (failed.length) warnings.push(`${failed.join(", ")} couldn't be assigned`);
      if (res.data.photosError) warnings.push("its photos couldn't be saved");
      setCreateWarning(warnings.length
        ? `“${res.data.title}” was created, but ${warnings.join(", and ")}. Add them from the job.`
        : "");
      setFormPhotos([]);
      setOrders((prev) => [{ checklistItems: [], ...res.data, assignments }, ...prev]);
      setShowForm(false);
      setForm({ ...EMPTY_FORM });
      // A linked job was raised from somewhere else on purpose; show it.
      if (link) { setOpenId(res.data.id); setLink(null); }
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } } };
      setFormError(e?.response?.data?.error ?? "Failed to create work order.");
    } finally {
      setSaving(false);
    }
  }

  // Returns the API's refusal, or null. Going on hold asks why first, through
  // the dialog below, which calls back in with the reason.
  async function updateStatus(id: string, status: WorkOrderStatus, reason?: string): Promise<string | null> {
    if (status === "ON_HOLD" && !reason) { setHoldTarget(orders.find((o) => o.id === id) ?? null); return null; }
    if (status === "REJECTED" && !reason) { setRejectTarget(orders.find((o) => o.id === id) ?? null); return null; }
    try {
      const res = await api.patch(`/work-orders/${id}`, reason ? { status, reason } : { status });
      // Merged, not replaced. PATCH returns the row with `asset` and
      // `assignments` only — no `checklistItems` — so assigning the response
      // wholesale dropped the array the card's "3/6" counter reads, and the
      // next render threw on `.length`. Changing a status blanked the page.
      setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...res.data } : o)));
      setFlashId(id);
      window.setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 1500);
      return null;
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } } };
      return e?.response?.data?.error ?? "Couldn't change the status. Try again.";
    }
  }

  // Merge so any field the timer response omits is preserved.
  function applyTimer(id: string, result: TimerResult) {
    setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, ...result } : o)));
  }

  async function toggleTimer(order: WorkOrder) {
    setTimerError(null);
    // Pausing needs a reason, which the dialog collects and posts.
    if (order.timerStartedAt) { setPauseTarget(order); return; }
    setTimerBusyId(order.id);
    try {
      const res = await api.post(`/work-orders/${order.id}/timer`, { action: "resume" });
      applyTimer(order.id, res.data);
    } catch (err: unknown) {
      setTimerError((err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? "Couldn't resume the timer. Try again.");
    } finally {
      setTimerBusyId(null);
    }
  }

  // A building includes its floors: a job's location carries its parent, so
  // no tree is needed to tell.
  const inView = orders.filter((o) =>
    (view === "special" ? o.isSpecialProject : !o.isSpecialProject) &&
    (!placeFilter || o.location?.id === placeFilter || o.location?.parentId === placeFilter));
  // APPROVED was missing from the hand-written list here, so work a client had
  // signed off still counted as overdue, showed the red badge and appeared under
  // the OVERDUE filter — signed-off work reading as outstanding, which is the
  // thing the approval status exists to prevent.
  const overdueCount = inView.filter(isOverdue).length;
  // Each axis counted against the other's selection, so a chip's number says
  // how many rows clicking it would reveal rather than how many exist.
  const statusCounts = Object.fromEntries(
    STATUS_ORDER.map((s) => [
      s,
      inView.filter((o) => o.status === s && [...flags].every((f) => matchesFlag(o, f))).length,
    ])
  ) as Record<WorkOrderStatus, number>;
  const flagCounts = {
    OVERDUE: inView.filter((o) => isOverdue(o) && (statuses.size === 0 || statuses.has(o.status))).length,
    AWAITING: inView.filter((o) => awaitingClient(o) && (statuses.size === 0 || statuses.has(o.status))).length,
    REVIEW: inView.filter((o) => awaitingReview(o) && (statuses.size === 0 || statuses.has(o.status))).length,
  } as Record<WorkOrderFlag, number>;

  const filtered = inView.filter((o) => passesFilters(o, statuses, flags));
  const sorted = [...filtered].sort((a, b) => {
    switch (sortKey) {
      case "STATUS":
        return STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
      case "NEWEST":
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      case "DUE_SOON":
        if (!a.dueDate && !b.dueDate) return 0;
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
      case "PRIORITY":
        return PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
      case "TITLE":
        return a.title.localeCompare(b.title);
      case "SMART":
      default: {
        // Closed orders sink; among open ones: priority, then overdue-first,
        // then soonest due, then newest. Work parked with the client ranks
        // between the two — see triageRank; sorting it as plain "closed" buried
        // the one row somebody still has to act on beneath every finished job.
        const term = triageRank(a) - triageRank(b);
        if (term !== 0) return term;
        const prio = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
        if (prio !== 0) return prio;
        const overdue = (isOverdue(a) ? 0 : 1) - (isOverdue(b) ? 0 : 1);
        if (overdue !== 0) return overdue;
        if (a.dueDate || b.dueDate) {
          if (!a.dueDate) return 1;
          if (!b.dueDate) return -1;
          const due = new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
          if (due !== 0) return due;
        }
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
    }
  });

  // The row the pane is showing. Resolved from the *filtered* list so that
  // narrowing the queue past the open order closes the pane rather than leaving
  // it showing something the list no longer contains.
  const openOrder = openId ? sorted.find((o) => o.id === openId) ?? null : null;
  const workCount = orders.filter((o) => !o.isSpecialProject).length;
  const specialCount = orders.filter((o) => o.isSpecialProject).length;

  return (
    <div className="tu-page">
      {/* Header */}
      <div className="tu-page-header" style={{ marginBottom: 20 }}>
        <div>
          <h2 className="tu-page-title">{mode === "calendar" ? "Calendar" : view === "special" ? "Special Projects" : "Work Orders"}</h2>
          {mode !== "calendar" && !loading && overdueCount > 0 && (
            <p className="tu-page-sub tu-danger-text">{overdueCount} overdue</p>
          )}
        </div>
        <div className="tu-page-actions">
          {/* List / Calendar toggle */}
          <div className="tu-segmented">
            {([
              { key: "queue" as const, label: "Queue" },
              { key: "cards" as const, label: "Cards" },
              { key: "calendar" as const, label: "Calendar" },
            ]).map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => setMode(m.key)}
                className={mode === m.key ? "tu-active" : undefined}
              >
                {m.label}
              </button>
            ))}
          </div>
          {!loading && <PrintListButton ids={sorted.map((o) => o.id)} />}
          <button onClick={() => setShowForm(true)} className="tu-btn-primary">
            + New
          </button>
        </div>
      </div>

      {/* View toggle */}
      {mode !== "calendar" && (
      <div className="tu-toolbar">
        {([
          { key: "work" as const, label: "Work Orders", count: workCount },
          { key: "special" as const, label: "Special Projects", count: specialCount },
        ]).map((t) => (
          <button
            key={t.key}
            onClick={() => { setView(t.key); setStatuses(new Set()); setFlags(new Set()); }}
            className={`tu-view-pill${view === t.key ? " tu-active" : ""}`}
          >
            {t.label}{t.count > 0 ? ` (${t.count})` : ""}
          </button>
        ))}
      </div>
      )}

      {/* Status filters */}
      {mode !== "calendar" && !loading && (
        <div className="tu-toolbar">
          <WorkOrderFilters
            statuses={statuses}
            onStatusesChange={setStatuses}
            flags={flags}
            onFlagsChange={setFlags}
            statusCounts={statusCounts}
            flagCounts={flagCounts}
            // Review is staff business; a client sees unreviewed work as "being checked".
            availableFlags={isClient ? ["OVERDUE", "AWAITING"] : undefined}
          />
          <WorkLocationSelect
            accountId={accountId}
            value={placeFilter}
            onChange={setPlaceFilter}
            emptyLabel="All locations"
            ariaLabel="Filter by location"
            style={{ minWidth: 170, width: "auto", padding: "6px 30px 6px 10px", fontSize: 12.5 }}
          />
          <label className="tu-toolbar-spacer" style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, fontWeight: 500, color: "var(--tu-text-subtle)" }}>
            Sort
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="tu-select"
              style={{ minWidth: 150, padding: "6px 30px 6px 10px", fontSize: 12.5 }}
              aria-label="Sort work orders"
            >
              {SORT_OPTIONS.map((s) => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {/* Create form */}
      {showForm && (
        <div className="tu-card" style={{ padding: 20, marginBottom: 24 }}>
          <h3 className="tu-card-title" style={{ marginBottom: link ? 8 : 16 }}>New Work Order</h3>
          {link && (
            <div className="tu-link-note">
              <span>🔗 {link.label}</span>
              <button type="button" className="tu-btn-ghost tu-btn-sm" onClick={() => setLink(null)}>Unlink</button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className="tu-label">Title *</label>
              <input
                className="tu-input"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="Work order title"
              />
            </div>
            <div className="col-span-2">
              <label className="tu-label">Description</label>
              <textarea
                className="tu-textarea"
                rows={3}
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Optional description"
              />
            </div>
            <div>
              <label className="tu-label">Priority</label>
              <select
                className="tu-select" style={{ width: "100%" }}
                value={form.priority}
                onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as WorkOrderPriority }))}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
            <div>
              <label className="tu-label">Category</label>
              <CategorySelect
                style={{ width: "100%" }}
                value={form.category}
                onChange={(category) => setForm((f) => ({ ...f, category }))}
              />
            </div>
            <div>
              <label className="tu-label">Due Date</label>
              <input
                type="date"
                className="tu-input"
                value={form.dueDate}
                onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))}
              />
              {!form.dueDate && (
                <p className="text-[11px] text-[var(--tu-text-subtle)] mt-1">{defaultDueHint(form.priority)}</p>
              )}
            </div>
            <div>
              <label className="tu-label">Asset</label>
              <select
                className="tu-select" style={{ width: "100%" }}
                value={form.assetId}
                onChange={(e) => {
                  const assetId = e.target.value;
                  setForm((f) => ({ ...f, assetId, locationId: placeForAsset(assets, assetId, f.locationId) }));
                }}
              >
                <option value="">No asset</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="tu-label" htmlFor="wo-location">Location</label>
              <WorkLocationSelect
                id="wo-location"
                accountId={accountId}
                value={form.locationId}
                onChange={(locationId) => setForm((f) => ({ ...f, locationId }))}
              />
            </div>
            {/* Two people reporting the same fault. A follow-up is new work
                on purpose, so it is not second-guessed. */}
            {!link && (
              <div className="col-span-2">
                <DuplicateHint orders={orders} assetId={form.assetId} title={form.title} accountId={accountId} />
              </div>
            )}
            <div className="col-span-2">
              <ReportPhotoPicker
                photos={formPhotos}
                onChange={(files) => { setFormPhotos(files); setFormError(""); }}
                onError={setFormError}
                disabled={saving}
                max={8}
                hint="Shown as the job's first update."
              />
            </div>
            {canAssign && (
              <div className="col-span-2">
                <span className="tu-label">Assign to</span>
                {employees.length === 0 ? (
                  <p className="text-[12px] text-[var(--tu-text-subtle)]">
                    Nobody on this site&apos;s roster yet. You can assign people later from the job.
                  </p>
                ) : (
                  <AssigneeList
                    people={employees}
                    selected={new Set(form.assigneeIds)}
                    category={form.category}
                    onToggle={(id) => setForm((f) => ({
                      ...f,
                      assigneeIds: f.assigneeIds.includes(id)
                        ? f.assigneeIds.filter((x) => x !== id)
                        : [...f.assigneeIds, id],
                    }))}
                  />
                )}
              </div>
            )}
            <div>
              <label className="tu-label">Expected Time</label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={0}
                  aria-label="Expected hours"
                  className="tu-input"
                  value={form.estHours}
                  onChange={(e) => setForm((f) => ({ ...f, estHours: e.target.value }))}
                  placeholder="Hours"
                />
                <input
                  type="number"
                  min={0}
                  max={59}
                  aria-label="Expected minutes"
                  className="tu-input"
                  value={form.estMinutes}
                  onChange={(e) => setForm((f) => ({ ...f, estMinutes: e.target.value }))}
                  placeholder="Minutes"
                />
              </div>
            </div>
            {isManager && (
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="isSpecial"
                  checked={form.isSpecialProject}
                  onChange={(e) => setForm((f) => ({ ...f, isSpecialProject: e.target.checked }))}
                  className="rounded"
                />
                <label htmlFor="isSpecial" style={{ fontSize: 14, color: "var(--tu-text-body)" }}>Special Project</label>
              </div>
            )}
            {/* Drives the failure count behind MTBF on the Reports tab, so it
                has to mean "something broke" rather than "this was urgent". */}
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="isBreakdown"
                checked={form.isBreakdown}
                onChange={(e) => setForm((f) => ({ ...f, isBreakdown: e.target.checked }))}
                className="rounded"
              />
              <label htmlFor="isBreakdown" style={{ fontSize: 14, color: "var(--tu-text-body)" }}>
                Breakdown
                <span style={{ display: "block", fontSize: 12, color: "var(--tu-text-subtle)" }}>
                  Unplanned work because something failed. Counts toward reliability.
                </span>
              </label>
            </div>
          </div>
          {formError && <p className="tu-danger-text" style={{ fontSize: 12.5, marginTop: 12 }}>{formError}</p>}
          <div className="flex gap-3 justify-end mt-4">
            <button
              onClick={() => { setShowForm(false); setFormError(""); setForm({ ...EMPTY_FORM }); setFormPhotos([]); setLink(null); }}
              className="tu-btn-secondary"
            >
              Cancel
            </button>
            <button onClick={createWorkOrder} disabled={saving} className="tu-btn-primary">
              {saving ? (formPhotos.length > 0 ? "Uploading…" : "Creating…") : "Create"}
            </button>
          </div>
        </div>
      )}

      {createWarning && <div className="tu-error-banner" role="alert">{createWarning}</div>}
      {error && (
        <div className="tu-error-banner">
          Failed to load work orders.
        </div>
      )}
      {timerError && <div className="tu-error-banner" role="alert">{timerError}</div>}
      {holdTarget && (
        <ReasonDialog
          title="Put on hold"
          subtitle={`${workOrderRef(holdTarget.number)} · ${holdTarget.title}`}
          label="Why is it going on hold?"
          placeholder="Waiting for the replacement compressor."
          hint="Shown to staff as the job's status line. Clients don't see the reason."
          confirmLabel="Put on hold"
          onSubmit={(reason) => updateStatus(holdTarget.id, "ON_HOLD", reason)}
          onClose={() => setHoldTarget(null)}
        />
      )}
      {rejectTarget && (
        <ReasonDialog
          title={rejectWords(rejectTarget).title}
          subtitle={`${workOrderRef(rejectTarget.number)} · ${rejectTarget.title}`}
          label={rejectWords(rejectTarget).question}
          placeholder={rejectWords(rejectTarget).placeholder}
          hint={`${rejectionHint(rejectTarget)} A ${rejectWords(rejectTarget).past} job can't be reopened.`}
          confirmLabel={rejectWords(rejectTarget).action}
          onSubmit={(reason) => updateStatus(rejectTarget.id, "REJECTED", reason)}
          onClose={() => setRejectTarget(null)}
        />
      )}
      {pauseTarget && (
        <PauseTimerDialog
          order={pauseTarget}
          onClose={() => setPauseTarget(null)}
          onPaused={(r) => applyTimer(pauseTarget.id, r)}
        />
      )}

      {mode === "calendar" ? (
        <div className="tu-card" style={{ padding: 20 }}>
          <WorkOrderCalendar
            orders={orders}
            loading={loading}
            hrefFor={(wo) => `/accounts/${accountId}/work-orders/${wo.id}`}
          />
        </div>
      ) : mode === "queue" ? (
        <div className="tu-card" style={{ padding: 0, overflow: "hidden" }}>
          <div className="tu-split" data-selected={openOrder ? "true" : "false"}>
            <div className="tu-queue-pane">
              <WorkOrderQueue
                orders={sorted}
                selectedId={openId}
                onSelect={setOpenId}
                loading={loading}
                changedId={flashId}
                // Every row belongs to this account; saying so on each would be
                // the same six words repeated down the rail.
                showAccount={false}
                isClient={isClient}
              />
            </div>
            {openOrder ? (
              <WorkOrderDetailPanel
                // Keyed so moving down the queue remounts rather than carrying
                // the previous job's half-typed note across to the next one.
                key={openOrder.id}
                order={openOrder}
                onChanged={applyChange}
                onClose={() => setOpenId(null)}
                canManage={canAssign}
                canActOnStatus={!isClient && (!openOrder.isSpecialProject || isManager)}
                isClient={isClient}
              />
            ) : (
              <div className="tu-detail-empty">
                <div>
                  <p style={{ margin: 0, fontWeight: 600, fontSize: 14, color: "var(--tu-text-heading)" }}>
                    Choose a work order
                  </p>
                  <p style={{ margin: "6px 0 0", fontSize: 13 }}>
                    Pick one from the queue, or press ↓ to start at the top.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => <div key={i} className="tu-skeleton" style={{ height: 80, borderRadius: "var(--tu-radius-lg)" }} />)}
        </div>
      ) : filtered.length === 0 ? (
        <div className="tu-card">
          {inView.length === 0 ? (
            <EmptyState
              icon="workOrder"
              title="No work orders yet"
              hint="Create the first work order for this site with the + New button."
            />
          ) : (
            <EmptyState
              icon="search"
              title="No matching work orders"
              hint="Try a different status filter to widen the results."
            />
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {sorted.map((order) => {
            const overdue = isOverdue(order);
            const priorityCfg = PRIORITY_CONFIG[order.priority];
            const statusCfg = workOrderStatusFor(order);
            const isRejected = order.status === "REJECTED";
            const signOff = signOffCue(order, isClient);
            const nextStatuses = STAFF_TRANSITIONS[order.status];

            return (
              <div key={order.id} className={`tu-wo-card${flashId === order.id ? " tu-changed" : ""}`} style={isRejected ? { opacity: 0.9 } : undefined}>
                {/* Top row: title + status pill */}
                <div className="flex items-start justify-between gap-3 mb-2">
                  <Link
                    href={`/accounts/${accountId}/work-orders/${order.id}`}
                    className="tu-wo-title flex-1"
                    style={isRejected ? { color: "var(--tu-text-subtle)" } : undefined}
                  >
                    <span className="tu-wo-ref" style={{ marginRight: 6 }}>{workOrderRef(order.number)}</span>
                    {order.title}
                  </Link>
                  <span className={`shrink-0 ${statusCfg.badge}`}>{statusCfg.label}</span>
                </div>

                {/* Meta row */}
                <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
                  {signOff && <span className="tu-badge tu-badge-info">⏳ {signOff}</span>}
                  {order.isSpecialProject && (
                    <span className="tu-badge tu-badge-warning">★ Special Project</span>
                  )}
                  <span className={priorityCfg.cls}>{priorityCfg.label}</span>
                  {order.category && (
                    <span className="tu-chip">{order.category}</span>
                  )}
                  {order.dueDate && (
                    <span className={overdue ? "tu-badge tu-badge-danger" : "tu-chip"}>
                      {overdue ? "Overdue · " : "Due "}
                      {formatDate(order.dueDate)}
                    </span>
                  )}
                  {order.asset && (
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--tu-text-brand)" }}>› {order.asset.name}</span>
                  )}
                  {(() => {
                    const running = order.status === "IN_PROGRESS" && order.timerStartedAt != null;
                    const liveSeconds =
                      order.actualSeconds +
                      (running && order.timerStartedAt
                        ? Math.floor((nowTick + getServerClockOffset() - new Date(order.timerStartedAt).getTime()) / 1000)
                        : 0);
                    const est = order.estimatedMinutes;
                    const hasData = est != null || order.actualSeconds > 0 || running;
                    if (!hasData) return null;
                    const over = est != null && liveSeconds / 60 > est;
                    return (
                      <span
                        className={`tu-timer${running ? " tu-timer-running" : over ? " tu-timer-over" : ""}`}
                        title={running ? "Timer running" : over ? "Over estimated man-hours" : "Logged / estimated man-hours"}
                      >
                        {running ? (
                          <span className="tu-timer-dot" aria-hidden="true" />
                        ) : (
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M12 7v5l3 2" />
                          </svg>
                        )}
                        <span className={running ? "tu-timer-clock" : undefined}>
                          {running ? formatTimer(liveSeconds) : liveSeconds > 0 ? formatHM(liveSeconds / 60) : "0m"}
                        </span>
                        {est != null && <span className="tu-timer-est">/ {formatHM(est)}</span>}
                      </span>
                    );
                  })()}
                  {order.status === "IN_PROGRESS" && !isClient && canAct && (
                    <button
                      onClick={() => toggleTimer(order)}
                      disabled={timerBusyId === order.id}
                      className={`tu-timer-btn ${order.timerStartedAt ? "tu-timer-btn-pause" : "tu-timer-btn-resume"}`}
                      title={order.timerStartedAt ? "Pause timer" : "Resume timer"}
                    >
                      {timerBusyId === order.id ? "…" : order.timerStartedAt ? "❚❚ Pause" : "▶ Resume"}
                    </button>
                  )}
                </div>

                {order.description && (
                  <p className="tu-wo-desc line-clamp-2">{order.description}</p>
                )}

                {/* Pipeline or rejected banner */}
                {isRejected ? (
                  <div className="tu-inline-notice tu-inline-notice-danger">
                    {isCancellation(order) ? "This job was cancelled." : "This work order was rejected."}
                  </div>
                ) : (
                  <StatusPipeline status={order.status} steps={PIPELINE_STEPS} verified={!!order.verifiedAt} ariaLabel={`Status: ${statusCfg.label}`} />
                )}

                {/* Footer: assignment + created */}
                <div className="tu-wo-meta">
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="truncate">
                      {order.assignments.length > 0 ? order.assignments.map((a) => a.employee.name).join(", ") : "Unassigned"}
                    </span>
                    {!isClient && canAssign && !isTerminal(order) && (
                      <button onClick={() => openAssignModal(order)} className="tu-link shrink-0">
                        {order.assignments.length > 0 ? "Edit" : "+ Assign"}
                      </button>
                    )}
                  </span>
                  {order.checklistItems.length > 0 && (
                    <span className="shrink-0">
                      <span className="tu-figure">
                        {order.checklistItems.filter((i) => i.isDone).length}/{order.checklistItems.length}
                      </span>{" "}
                      steps
                    </span>
                  )}
                  <span className="shrink-0">Created {formatDate(order.createdAt)}</span>
                </div>

                {/* Action buttons */}
                {!isClient && canAct && nextStatuses.length > 0 && (
                  <div className="tu-wo-actions">
                    {nextStatuses.map((ns) => (
                      <button
                        key={ns}
                        onClick={() => updateStatus(order.id, ns)}
                        className={`tu-action-btn${
                          ns === "REJECTED"
                            ? " tu-action-reject"
                            : ns === "COMPLETED"
                            ? " tu-action-complete"
                            : ns === "ON_HOLD"
                            ? " tu-action-hold"
                            : ""
                        }`}
                      >
                        {transitionLabel(order.status, ns)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Assign-employees modal */}
      {assigningOrder && (
        <div
          className="tu-modal-overlay"
          onClick={() => setAssigningOrder(null)}
          role="presentation"
        >
          <div
            className="tu-modal" style={{ maxWidth: 440 }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Assign employees"
          >
            <div className="tu-modal-header" style={{ display: "block" }}>
              <h3 className="tu-modal-title" style={{ fontSize: 14 }}>Assign Employees</h3>
              <p className="truncate" style={{ fontSize: 12, color: "var(--tu-text-subtle)", margin: "2px 0 0" }}>{assigningOrder.title}</p>
            </div>

            <div className="flex-1 overflow-y-auto">
              {employeesLoading ? (
                <p className="tu-empty-hint" style={{ textAlign: "center", padding: "40px 0", margin: 0 }}>Loading employees…</p>
              ) : employees.length === 0 ? (
                <p className="tu-empty-hint" style={{ textAlign: "center", padding: "40px 0", margin: 0 }}>No employees on this site.</p>
              ) : (
                employees.map((emp) => {
                  const assigned = assigningOrder.assignments.some((a) => a.employeeId === emp.id);
                  return (
                    <button
                      key={emp.id}
                      onClick={() => toggleAssignment(assigningOrder, emp)}
                      disabled={togglingId !== null}
                      aria-pressed={assigned}
                      className="tu-pick-row"
                    >
                      <span className="min-w-0">
                        <span className="tu-pick-name truncate">{emp.name}</span>
                        {emp.position && <span className="tu-pick-sub">{emp.position}</span>}
                      </span>
                      <span
                        className={`tu-pick-check${assigned ? " tu-checked" : ""}`}
                        aria-hidden="true"
                      >
                        {togglingId === emp.id ? "…" : "✓"}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {assignError && <p className="tu-danger-text" style={{ fontSize: 12.5, padding: "8px 20px", margin: 0 }}>{assignError}</p>}

            <div className="tu-modal-footer">
              <button onClick={() => setAssigningOrder(null)} className="tu-btn-primary">
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
