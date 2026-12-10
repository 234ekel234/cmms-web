"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import api, { errorMessage } from "@/lib/api";
import { frequencyMeta } from "@/lib/maintenancePlans";
import { CUSTOM_DAYS, getPeriodStartUTC, isBeforeStart, lastDayOfPeriod, pmSchedule, stepPeriod, type PmSchedule } from "@/lib/pmPeriod";
import { pmControlNumber } from "@/lib/pmControlNumber";
import { useUnsavedChanges } from "@/lib/useUnsavedChanges";
import { useConfirm } from "@/components/ConfirmDialog";
import { startLoad } from "@/lib/startLoad";
import { useAuth } from "@/context/AuthContext";
import { canManage } from "@/lib/rbac";
import { findingDraft, isPmFinding, raiseWorkOrderHref } from "@/lib/linkedWorkOrders";
import { workOrderRef } from "@/lib/workOrders";
import { workOrderStatusFor } from "@/lib/statuses";
import WorkLocationSelect from "@/components/WorkLocationSelect";
import { discardQueued, listOutbox, OUTBOX_EVENT, queueRound, roundsOf, type OutboxRound } from "@/lib/offlineOutbox";
import { locationPath, type AssetLocationRef } from "@/lib/assetLocations";
import GridAssetPicker, { MAX_GRID_ROWS, type PickableAsset } from "@/components/GridAssetPicker";
import { cellKey, gridRows, type GridRow } from "@/lib/pmGrid";

type PMItem = { id: string; label: string; order: number };
type PMSection = { id: string; title: string; answerOptions: string[]; order: number; items: PMItem[] };
type PMLog = {
  id: string;
  scheduledDate: string;
  completedAt: string;
  performedByName: string;
  /** With createdAt, the control number — see lib/pmControlNumber. */
  number: number;
  createdAt: string;
  isDraft: boolean;
  isLate: boolean;
  /** Team only: someone who worked on it scanned the place's sticker that day. Null with no location, or a draft. */
  scannedOnSite?: boolean | null;
  // `answeredByName` is per-answer and internal — the API withholds it from
  // clients, so it is optional here rather than assumed present.
  items: {
    id: string; itemId: string; answer: string; remarks: string | null; answeredAt: string; answeredByName?: string | null;
    /** Grid rounds: the asset this answer is about. */
    assetId?: string | null; asset?: { id: string; name: string; assetCode?: string | null } | null;
  }[];
  /** Work raised from this round's findings. Only the logs read carries it, not a save's reply. */
  workOrders?: { id: string; number: number; title: string; status: string; acceptedAt?: string | null; sourcePmItemId: string | null; sourcePmAssetId?: string | null }[];
};
type Assignment = {
  id: string;
  checklist: { id: string; name: string; frequency: string; intervalDays?: number | null; sections: PMSection[] };
  asset: { id: string; name: string } | null;
  /** Where the round is walked. */
  location?: AssetLocationRef | null;
  /** Where an "every N days" checklist's cycle starts on this site. */
  startDate?: string;
  /** A grid checklist's rows (PM_ASSET_GRID.md); empty on an ordinary one. */
  gridAssets?: { id: string; assetId: string; asset: { id: string; name: string; assetCode?: string | null; archivedAt?: string | null } }[];
  logs: PMLog[];
};
type ItemState = { answer: string; remarks: string; answeredAt?: string; answeredByName?: string | null };

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// Periods come from lib/pmPeriod (the server's rule); `date` is a UTC label.
const getPeriodStart = (date: Date, schedule: PmSchedule) => getPeriodStartUTC(schedule, date);

function formatPeriod(date: Date, schedule: PmSchedule): string {
  const y = date.getUTCFullYear(), m = date.getUTCMonth(), d = date.getUTCDate();
  if (schedule.frequency === CUSTOM_DAYS) {
    const end = lastDayOfPeriod(schedule, date);
    return `${MONTHS[m]} ${d} – ${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  }
  switch (schedule.frequency) {
    case "DAILY":   return `${MONTHS[m]} ${d}, ${y}`;
    case "WEEKLY": {
      const end = new Date(Date.UTC(y, m, d + 6));
      return `${MONTHS[m]} ${d} – ${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
    }
    case "MONTHLY":       return `${MONTHS[m]} ${y}`;
    case "QUARTERLY":     return `Q${Math.floor(m / 3) + 1} ${y}`;
    case "SEMI_ANNUALLY": return `${m < 6 ? "1st" : "2nd"} half ${y}`;
    case "ANNUALLY":      return `${y}`;
    default:              return `${MONTHS[m]} ${d}, ${y}`;
  }
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function fmtDateTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// Compact chip label for the history strip, per frequency.
function shortPeriodLabel(date: Date, schedule: PmSchedule): string {
  const y = date.getUTCFullYear(), m = date.getUTCMonth(), d = date.getUTCDate();
  switch (schedule.frequency) {
    case "WEEKLY":        return `${MONTHS[m]} ${d}`;
    case "MONTHLY":       return `${MONTHS[m]} '${String(y).slice(2)}`;
    case "QUARTERLY":     return `Q${Math.floor(m / 3) + 1} '${String(y).slice(2)}`;
    case "SEMI_ANNUALLY": return `${m < 6 ? "1st" : "2nd"} half '${String(y).slice(2)}`;
    case "ANNUALLY":      return `${y}`;
    default:              return `${MONTHS[m]} ${d}`; // DAILY
  }
}

// How many recent occurrences the history strip shows, per frequency.
const HISTORY_COUNTS: Record<string, number> = {
  DAILY: 14, WEEKLY: 8, MONTHLY: 12, QUARTERLY: 6, SEMI_ANNUALLY: 4, ANNUALLY: 5,
};

type OccStatus = "done" | "partial" | "missed" | "due";
const OCC_CONFIG: Record<OccStatus, { bg: string; dot: string; text: string; label: string }> = {
  done:    { bg: "bg-[var(--tu-soft-success)]", dot: "bg-[var(--tu-status-completed)]", text: "text-[var(--tu-on-success)]", label: "Done" },
  partial: { bg: "bg-[var(--tu-soft-warning)]", dot: "bg-[var(--tu-priority-high)]", text: "text-[var(--tu-on-warning)]", label: "Partial" },
  missed:  { bg: "bg-[var(--tu-soft-danger)]",   dot: "bg-[var(--tu-priority-critical)]",   text: "text-[var(--tu-on-danger)]",   label: "Missed" },
  due:     { bg: "bg-[var(--tu-bg-surface)]",    dot: "bg-[var(--tu-text-disabled)]",  text: "text-[var(--tu-text-subtle)]",  label: "Due" },
};

export default function ChecklistFormPage() {
  const params = useParams();
  const router = useRouter();
  const accountId = params.accountId as string;
  const assignmentId = params.assignmentId as string;

  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [allLogs, setAllLogs] = useState<PMLog[]>([]);
  const searchParams = useSearchParams();
  const { user } = useAuth();
  // `?period=YYYY-MM-DD` opens that round — a work order raised from a finding
  // links back here with it.
  const [selectedDate, setSelectedDate] = useState(() => {
    const asked = searchParams.get("period");
    const at = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? new Date(`${asked}T00:00:00Z`) : null;
    if (at && !Number.isNaN(at.getTime())) return at;
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  });
  const [periodLog, setPeriodLog] = useState<PMLog | null>(null);
  const [itemStates, setItemStates] = useState<Record<string, ItemState>>({});
  const [isEditing, setIsEditing] = useState(true);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState("");
  // Answers changed since the period was loaded or last saved. Leaving — by a
  // link, the period arrows or the history strip — asks first while this holds.
  const [dirty, setDirty] = useState(false);
  const confirm = useConfirm();
  useUnsavedChanges(dirty);
  // Captured once so the history window stays stable across re-renders.
  const [nowMs] = useState(() => Date.now());
  // Moving an "every N days" checklist's start date — staff, and only before
  // the first round, which is when the API allows it.
  const [startEdit, setStartEdit] = useState<string | null>(null);
  const [startSaving, setStartSaving] = useState(false);

  async function saveStartDate() {
    if (!assignment || !startEdit) return;
    setStartSaving(true);
    setError(null);
    try {
      const res = await api.patch(`/accounts/${accountId}/pm-checklists/${assignmentId}`, { startDate: startEdit });
      const next = { ...assignment, startDate: res.data.startDate as string };
      setAssignment(next);
      setStartEdit(null);
      // Land on the first period if the one on screen is now before it.
      const sched = pmSchedule(next.checklist, next);
      if (isBeforeStart(sched, getPeriodStartUTC(sched, selectedDate))) setSelectedDate(new Date(next.startDate));
    } catch (err) {
      setError(errorMessage(err, "Could not change the start date."));
    } finally {
      setStartSaving(false);
    }
  }

  // Where the round is walked. Staff may move it any time; it says where to
  // go, not when, so filed rounds are unaffected.
  const [locEdit, setLocEdit] = useState<string | null>(null);
  const [locSaving, setLocSaving] = useState(false);

  async function saveLocation() {
    if (!assignment || locEdit === null) return;
    setLocSaving(true);
    setError(null);
    try {
      const res = await api.patch(`/accounts/${accountId}/pm-checklists/${assignmentId}`, { locationId: locEdit || null });
      setAssignment({ ...assignment, location: res.data.location ?? null });
      setLocEdit(null);
    } catch (err) {
      setError(errorMessage(err, "Could not change the location."));
    } finally {
      setLocSaving(false);
    }
  }

  // A grid's rows: which assets each round covers. Staff may change them any
  // time — which units are inspected is not when — and rounds already filed
  // keep their answers for a unit taken off.
  const [rowsEdit, setRowsEdit] = useState<string[] | null>(null);
  const [siteAssets, setSiteAssets] = useState<PickableAsset[]>([]);
  const [rowsSaving, setRowsSaving] = useState(false);
  // The grid cell whose remark is being written, by cellKey.
  const [noteFor, setNoteFor] = useState<string | null>(null);

  async function openRowsEdit() {
    if (!assignment) return;
    setRowsEdit((assignment.gridAssets ?? []).map((r) => r.assetId));
    try {
      const res = await api.get(`/accounts/${accountId}/assets`);
      const live: PickableAsset[] = res.data.filter((a: { isArchived?: boolean }) => !a.isArchived);
      // A current row whose asset has since been archived stays offered, so
      // saving does not quietly drop it.
      const liveIds = new Set(live.map((a) => a.id));
      const kept = (assignment.gridAssets ?? [])
        .filter((r) => !liveIds.has(r.assetId))
        .map((r) => ({ id: r.assetId, name: `${r.asset.name} (archived)`, category: "", assetCode: r.asset.assetCode ?? null }));
      setSiteAssets([...live, ...kept]);
    } catch (err) {
      setError(errorMessage(err, "Could not load the site's assets."));
    }
  }

  async function saveRows() {
    if (!assignment || !rowsEdit) return;
    setRowsSaving(true);
    setError(null);
    try {
      const res = await api.patch(`/accounts/${accountId}/pm-checklists/${assignmentId}`, { assetIds: rowsEdit });
      setAssignment({ ...assignment, gridAssets: res.data.gridAssets ?? [] });
      setRowsEdit(null);
    } catch (err) {
      setError(errorMessage(err, "Could not change the assets."));
    } finally {
      setRowsSaving(false);
    }
  }

  const fetchData = useCallback(async () => {
    try {
      const [assignRes, logsRes] = await Promise.all([
        api.get(`/accounts/${accountId}/pm-checklists`),
        api.get(`/account-pm-checklists/${assignmentId}/logs`),
      ]);
      const found: Assignment = assignRes.data.find((a: Assignment) => a.id === assignmentId);
      if (!found) { router.push(`/accounts/${accountId}/checklists`); return; }
      setAssignment(found);
      setAllLogs(logsRes.data);
    } catch {
      setError("Failed to load checklist.");
    } finally {
      setLoading(false);
    }
  }, [accountId, assignmentId, router]);

  useEffect(() => startLoad(fetchData), [fetchData]);

  // Rounds of this checklist saved on this phone and not sent yet
  // (lib/offlineOutbox.ts), by period. One that disappears has been sent, so
  // the server's copy is read again.
  const [queued, setQueued] = useState<Record<string, OutboxRound>>({});
  const queuedKeys = useRef<string[]>([]);
  const loadQueued = useCallback(async (isCancelled?: () => boolean) => {
    if (!user) return;
    const rows = roundsOf(await listOutbox(user.id)).filter((r) => r.assignmentId === assignmentId);
    if (isCancelled?.()) return;
    const sent = queuedKeys.current.some((k) => !rows.some((r) => r.periodStart === k));
    queuedKeys.current = rows.map((r) => r.periodStart);
    setQueued(Object.fromEntries(rows.map((r) => [r.periodStart, r])));
    if (sent) void fetchData();
  }, [user, assignmentId, fetchData]);
  useEffect(() => {
    const stop = startLoad(loadQueued);
    const onChange = () => { void loadQueued(); };
    window.addEventListener(OUTBOX_EVENT, onChange);
    return () => { stop(); window.removeEventListener(OUTBOX_EVENT, onChange); };
  }, [loadQueued]);

  // Load the chosen period's answers into the form whenever the period, the
  // filed rounds or the checklist change. Done during render rather than in an
  // effect, so the form never paints one frame of the previous period.
  const [shownFor, setShownFor] = useState<{ date: Date; logs: PMLog[]; assignment: Assignment; queued: Record<string, OutboxRound> } | null>(null);
  if (assignment && (shownFor?.date !== selectedDate || shownFor.logs !== allLogs || shownFor.assignment !== assignment || shownFor.queued !== queued)) {
    setShownFor({ date: selectedDate, logs: allLogs, assignment, queued });
    const periodStart = getPeriodStart(selectedDate, pmSchedule(assignment.checklist, assignment));
    const log = allLogs.find((l) => new Date(l.scheduledDate).getTime() === periodStart.getTime()) ?? null;
    const waiting = queued[periodStart.toISOString().slice(0, 10)];
    setPeriodLog(log);
    if (waiting) {
      // Answers saved on this phone are newer than anything the server has.
      const states: Record<string, ItemState> = {};
      for (const li of log?.items ?? []) {
        states[cellKey(li.itemId, li.assetId)] = { answer: li.answer, remarks: li.remarks ?? "", answeredAt: li.answeredAt, answeredByName: li.answeredByName ?? null };
      }
      for (const qi of waiting.items) states[cellKey(qi.itemId, qi.assetId)] = { answer: qi.answer, remarks: qi.remarks ?? "" };
      setItemStates(states);
      setIsEditing(waiting.isDraft || waiting.status === "failed");
    } else if (log) {
      const states: Record<string, ItemState> = {};
      for (const li of log.items) {
        states[cellKey(li.itemId, li.assetId)] = { answer: li.answer, remarks: li.remarks ?? "", answeredAt: li.answeredAt, answeredByName: li.answeredByName ?? null };
      }
      setItemStates(states);
      setIsEditing(log.isDraft);
    } else {
      setItemStates({});
      setIsEditing(true);
    }
    setDirty(false);
  }

  // Answers are keyed by cell — `cellKey(question, asset)` — so a grid
  // checklist (several assets, lib/pmGrid.ts) and an ordinary one (one row, no
  // asset) share every rule below. A "block" is one section for one row.
  const setAnswer = useCallback((key: string, answer: string) => {
    setDirty(true);
    setItemStates((prev) => ({ ...prev, [key]: { ...prev[key], answer, remarks: prev[key]?.remarks ?? "" } }));
  }, []);

  const setRemarks = useCallback((key: string, remarks: string) => {
    setDirty(true);
    setItemStates((prev) => ({ ...prev, [key]: { ...prev[key], remarks, answer: prev[key]?.answer ?? "" } }));
  }, []);

  /** Fills a block's unanswered cells with the first (satisfactory) option. Answers already given stay. */
  const fillBlockOk = useCallback((sec: PMSection, assetId: string | null) => {
    const ok = sec.answerOptions[0];
    if (!ok) return;
    setDirty(true);
    setItemStates((prev) => {
      const next = { ...prev };
      for (const it of sec.items) {
        const k = cellKey(it.id, assetId);
        if (!next[k]?.answer) next[k] = { ...next[k], answer: ok, remarks: next[k]?.remarks ?? "" };
      }
      return next;
    });
  }, []);

  const rows: GridRow[] = gridRows(assignment?.gridAssets, periodLog?.items);
  const isGrid = rows[0]?.assetId != null;
  const requiredRows = rows.filter((r) => r.required);

  const cell = (itemId: string, assetId: string | null) => itemStates[cellKey(itemId, assetId)];
  function blockFilled(sec: PMSection, assetId: string | null) {
    return sec.items.length > 0 && sec.items.every((it) => !!cell(it.id, assetId)?.answer);
  }
  function blockTouched(sec: PMSection, assetId: string | null) {
    return sec.items.some((it) => !!cell(it.id, assetId)?.answer);
  }
  // Locked: answered on a round that has been *submitted*. A draft's saved
  // answers carry a time too, but a draft was never published and the API
  // lets it be corrected — locking it on screen made a mistyped answer
  // permanent the moment it was saved.
  const roundSubmitted = !!periodLog && !periodLog.isDraft;
  function blockSubmitted(sec: PMSection, assetId: string | null) {
    return roundSubmitted && sec.items.length > 0 && sec.items.every((it) => !!cell(it.id, assetId)?.answeredAt);
  }
  /** Every row the round must cover is filled for this section. */
  function sectionFilled(sec: PMSection) {
    return requiredRows.length > 0 && requiredRows.every((r) => blockFilled(sec, r.assetId));
  }
  function sectionTouched(sec: PMSection) {
    return rows.some((r) => blockTouched(sec, r.assetId));
  }
  function sectionSubmitted(sec: PMSection) {
    return requiredRows.length > 0 && requiredRows.every((r) => blockSubmitted(sec, r.assetId));
  }
  /** The section's cells, across every row shown. */
  function sectionCells(sec: PMSection): (ItemState | undefined)[] {
    return rows.flatMap((r) => sec.items.map((it) => cell(it.id, r.assetId)));
  }
  function sectionCompletedAt(sec: PMSection): string | null {
    if (!sectionFilled(sec)) return null;
    const times = sectionCells(sec).map((c) => c?.answeredAt).filter((t): t is string => !!t);
    if (!times.length) return null;
    return times.reduce((a, b) => (new Date(a) >= new Date(b) ? a : b));
  }
  /**
   * Who answered this section.
   *
   * Usually one person, and naming them is the point of the column. When a
   * draft has been picked up by somebody else it is genuinely more than one, and
   * saying so is more honest than crediting whoever happens to sort first.
   * Empty for rows written before the column existed, and for clients, who are
   * not shown attribution at all.
   */
  function sectionAnsweredBy(sec: PMSection): string | null {
    const names = new Set(
      sectionCells(sec)
        .map((c) => c?.answeredByName)
        .filter((n): n is string => !!n)
    );
    if (names.size === 0) return null;
    if (names.size === 1) return [...names][0];
    return `${names.size} people`;
  }

  function sectionStats() {
    const sections = assignment?.checklist.sections ?? [];
    const complete = sections.filter(sectionFilled);
    // A block begun and not finished is skipped on save. On a grid, a section
    // filled for some assets and not yet others is progress, not a problem —
    // those blocks are saved, and the round stays a draft until all are done.
    const incomplete = sections.filter((s) => rows.some((r) => blockTouched(s, r.assetId) && !blockFilled(s, r.assetId)));
    const anyBlock = sections.some((s) => rows.some((r) => blockFilled(s, r.assetId)));
    return { total: sections.length, completeCount: complete.length, anyBlock, incompleteTitles: incomplete.map((s) => s.title) };
  }

  // Moving to another period reloads the form, so it is a way of leaving too.
  async function confirmDiscard() {
    return !dirty || confirm({
      title: "Discard unsaved answers?",
      message: "Your answers since the last save will be lost.",
      confirmLabel: "Discard",
    });
  }

  async function navigate(dir: 1 | -1) {
    if (!assignment || !(await confirmDiscard())) return;
    setSelectedDate((prev) => stepPeriod(pmSchedule(assignment.checklist, assignment), prev, dir));
    setError(null); setSaveMsg("");
  }

  function isAtCurrentPeriod() {
    if (!assignment) return true;
    const schedule = pmSchedule(assignment.checklist, assignment);
    const current = getPeriodStart(new Date(), schedule);
    return getPeriodStart(selectedDate, schedule).getTime() >= current.getTime();
  }

  function isPastPeriod() {
    if (!assignment) return false;
    const schedule = pmSchedule(assignment.checklist, assignment);
    const current = getPeriodStart(new Date(), schedule);
    return getPeriodStart(selectedDate, schedule).getTime() < current.getTime();
  }

  async function handleSubmit() {
    if (!assignment || submitting) return;
    const { total, completeCount, anyBlock, incompleteTitles } = sectionStats();
    if (!anyBlock) {
      setError(isGrid ? "Fill in at least one section for one asset before saving." : "Fill in at least one complete section before saving.");
      return;
    }

    setSubmitting(true); setError(null);
    // Every filled block goes — on a grid that includes one row's finished
    // section while the next row is still to do.
    const items = assignment.checklist.sections.flatMap((sec) =>
      rows
        .filter((r) => blockFilled(sec, r.assetId))
        .flatMap((r) => sec.items.map((item) => {
          const c = cell(item.id, r.assetId);
          return {
            itemId: item.id,
            ...(r.assetId ? { assetId: r.assetId } : {}),
            answer: c.answer,
            remarks: c.remarks?.trim() || null,
          };
        })));
    // A round that has been submitted stays submitted. Draft-ness is derived
    // from how much is filled in, which is right while the round is being done
    // — but editing an already-submitted log with a section outstanding (the
    // checklist template gained one after it was filed) would otherwise ask the
    // API to reopen it, and the API refuses: a submitted round going back to
    // draft is what made its answers, their authors and its lateness verdict
    // rewritable. Mirrors `accountPMChecklistRoutes`: the client decides what to
    // offer, the API decides what to allow.
    const isDraft = periodLog && !periodLog.isDraft ? false : completeCount < total;
    // Submitting is the one step that cannot be taken back: from here the
    // answers are the record, and the API refuses to rewrite them.
    if (!isDraft) {
      setSubmitting(false);
      // Editing a round already submitted (to answer a section the template
      // gained since) is a save, not a first submission.
      const resubmit = !!periodLog && !periodLog.isDraft;
      const ok = await confirm({
        title: resubmit ? "Save changes to this submitted round?" : "Submit this round?",
        message: resubmit
          ? "The new answers become part of the record and can't be changed afterwards."
          : incompleteTitles.length > 0
          ? `Answers can't be changed after submitting. ${incompleteTitles.length} partly answered section${incompleteTitles.length === 1 ? " is" : "s are"} not included: ${incompleteTitles.join(", ")}.`
          : "Answers can't be changed after submitting.",
        confirmLabel: resubmit ? "Save" : "Submit",
        destructive: false,
      });
      if (!ok) return;
      setSubmitting(true);
    }
    const scheduledDate = selectedDate.toISOString().split("T")[0];

    try {
      let savedLog: PMLog;
      if (periodLog) {
        const res = await api.put(`/account-pm-checklists/${assignmentId}/logs/${periodLog.id}`, { items, isDraft });
        savedLog = res.data;
      } else {
        const res = await api.post(`/account-pm-checklists/${assignmentId}/logs`, { items, isDraft, scheduledDate });
        savedLog = res.data;
      }
      // The save's reply does not carry the jobs raised from the round; keep them.
      setAllLogs((prev) => [{ ...savedLog, workOrders: prev.find((l) => l.id === savedLog.id)?.workOrders }, ...prev.filter((l) => l.id !== savedLog.id)]);
      setDirty(false);
      if (isDraft) {
        const msg = incompleteTitles.length > 0
          ? isGrid
            ? `Saved. Half-answered rows in ${incompleteTitles.join(", ")} were skipped`
            : `Saved ${completeCount} section(s); ${incompleteTitles.length} incomplete skipped`
          : "Saved as partial";
        setSaveMsg(msg);
        setTimeout(() => setSaveMsg(""), 4000);
      } else {
        setIsEditing(false);
        setSaveMsg("Checklist submitted.");
      }
    } catch (err: unknown) {
      const e = err as { response?: { data?: { error?: string } }; isAxiosError?: boolean };
      // No signal: keep the round on this phone and send it later, with the time
      // it was done (lib/offlineOutbox.ts).
      if (e?.isAxiosError && !e.response && user) {
        const periodStart = getPeriodStart(selectedDate, pmSchedule(assignment.checklist, assignment)).toISOString().slice(0, 10);
        const kept = await queueRound({
          userId: user.id,
          accountId,
          assignmentId,
          checklistName: assignment.checklist.name,
          periodStart,
          logId: periodLog?.id ?? queued[periodStart]?.logId ?? null,
          items,
          isDraft,
          doneAt: new Date().toISOString(),
        });
        if (kept) {
          setDirty(false);
          if (!isDraft) setIsEditing(false);
          setSaveMsg(isDraft
            ? "Saved on this phone. It will be sent when you're back online."
            : "Submitted on this phone. It will be sent when you're back online, with the time you finished it.");
          return;
        }
      }
      setError(e?.response?.data?.error ?? errorMessage(err, "Failed to submit. Please try again."));
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="px-4 py-5 sm:p-8 flex items-center justify-center min-h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-[var(--tu-text-brand)] border-t-transparent" />
      </div>
    );
  }

  if (!assignment) {
    return <div className="px-4 py-5 sm:p-8 text-sm text-[var(--tu-on-danger)]">{error ?? "Checklist not found."}</div>;
  }

  const { checklist } = assignment;
  // Raising work from a finding is the team's call, not the client's — the API
  // refuses a client, so the button is not drawn for one.
  const canRaise = !!user && user.role !== "CLIENT";
  const schedule = pmSchedule(checklist, assignment);
  const freq = frequencyMeta(checklist.frequency, checklist.intervalDays);
  const atCurrent = isAtCurrentPeriod();
  const { total, completeCount, anyBlock, incompleteTitles } = sectionStats();
  // A grid's progress is in blocks (section × asset): twenty units with one
  // section each would otherwise read 0% until the very last one.
  const blocksTotal = total * requiredRows.length;
  const blocksDone = checklist.sections.reduce((n, sec) => n + requiredRows.filter((r) => blockFilled(sec, r.assetId)).length, 0);
  const progressPct = isGrid
    ? (blocksTotal > 0 ? Math.round((blocksDone / blocksTotal) * 100) : 0)
    : total > 0 ? Math.round((completeCount / total) * 100) : 0;

  // Recent occurrences (newest first): match each expected period to its log,
  // marking past periods with no log as "missed" and the current one as "due".
  const currentStart = getPeriodStart(new Date(nowMs), schedule).getTime();
  const selectedStart = getPeriodStart(selectedDate, schedule).getTime();
  // The first period of an "every N days" checklist: nothing before it is due,
  // so the strip and the ‹ button stop there.
  const atFirstPeriod = isBeforeStart(schedule, stepPeriod(schedule, selectedDate, -1));
  const historyCount = HISTORY_COUNTS[checklist.frequency] ?? 8;
  const history: { time: number; date: Date; status: OccStatus }[] = [];
  {
    let d = getPeriodStart(new Date(nowMs), schedule);
    for (let i = 0; i < historyCount && !isBeforeStart(schedule, d); i++) {
      const t = d.getTime();
      const log = allLogs.find((l) => new Date(l.scheduledDate).getTime() === t) ?? null;
      const status: OccStatus = log
        ? (log.isDraft ? "partial" : "done")
        : (t >= currentStart ? "due" : "missed");
      history.push({ time: t, date: d, status });
      d = stepPeriod(schedule, d, -1);
    }
  }
  const doneCount = history.filter((h) => h.status === "done").length;

  /**
   * One section of a grid checklist: the assets down the side, the section's
   * questions across, each cell one of the section's answer options. The
   * asset column stays put while the questions scroll sideways on a phone.
   * Findings on a submitted round are listed under the table, each with its
   * job or a way to raise one, keyed by the cell.
   */
  function renderGridSection(sec: PMSection) {
    const completedAt = sectionCompletedAt(sec);
    const answeredBy = sectionAnsweredBy(sec);
    const allLocked = sectionSubmitted(sec);
    const findings = periodLog && !periodLog.isDraft
      ? rows.flatMap((r) => sec.items
          .filter((it) => {
            const c = cell(it.id, r.assetId);
            return c?.answeredAt && isPmFinding(c.answer, sec.answerOptions);
          })
          .map((it) => ({ row: r, item: it, state: cell(it.id, r.assetId)! })))
      : [];
    const optionCls = (picked: boolean, finding: boolean) =>
      picked
        ? finding
          ? "bg-[var(--tu-soft-danger)] text-[var(--tu-on-danger)] border-[var(--tu-on-danger)]"
          : "bg-[var(--tu-soft-brand)] text-[var(--tu-text-brand)] border-[var(--tu-text-brand)]"
        : "border-[var(--tu-border)] text-[var(--tu-text-subtle)]";

    return (
      <div key={sec.id} className="bg-[var(--tu-bg-surface)] rounded-xl border border-[var(--tu-border)] shadow-sm overflow-hidden">
        <div className="bg-[var(--tu-bg-secondary-strong)] border-b border-[var(--tu-border)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-bold text-[var(--tu-text-heading)]">{sec.title}</span>
          {completedAt ? (
            <span className="text-xs font-semibold text-[var(--tu-on-success)]">
              {allLocked && "🔒 "}✓ {fmtDateTime(completedAt)}
              {answeredBy && <span className="font-normal opacity-80"> · {answeredBy}</span>}
            </span>
          ) : (
            <span className="text-xs text-[var(--tu-text-subtle)]">
              {requiredRows.filter((r) => blockFilled(sec, r.assetId)).length}/{requiredRows.length} assets done
            </span>
          )}
        </div>
        <div className="tu-scroll-x">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-[var(--tu-bg-secondary)] text-xs font-bold text-[var(--tu-text-subtle)]">
                <th scope="col" className="sticky left-0 z-[1] bg-[var(--tu-bg-secondary)] text-left px-3 py-2 min-w-[140px] border-b border-[var(--tu-border)]">Asset</th>
                {sec.items.map((it, i) => (
                  <th key={it.id} scope="col" className="text-left font-semibold px-2 py-2 min-w-[150px] max-w-[200px] align-bottom border-b border-[var(--tu-border)]">
                    {i + 1}. {it.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => {
                const rowLocked = blockSubmitted(sec, r.assetId);
                const editable = isEditing && !rowLocked;
                const filled = blockFilled(sec, r.assetId);
                const touched = blockTouched(sec, r.assetId);
                const notes = sec.items.filter((it) => {
                  const k = cellKey(it.id, r.assetId);
                  return noteFor === k || !!cell(it.id, r.assetId)?.remarks;
                });
                const stripe = ri % 2 === 1 ? "bg-[var(--tu-bg-secondary)]" : "bg-[var(--tu-bg-surface)]";
                return [
                  <tr key={r.assetId} className={stripe}>
                    <th scope="row" className={`sticky left-0 z-[1] ${stripe} text-left font-normal px-3 py-2 align-top border-b border-[var(--tu-border)]`}>
                      <Link href={`/accounts/${accountId}/assets/${r.assetId}`} className="text-sm font-medium text-[var(--tu-text-heading)] hover:underline">
                        {r.name}
                      </Link>
                      {r.assetCode && <span className="block text-xs text-[var(--tu-text-subtle)]">{r.assetCode}</span>}
                      {!r.required && <span className="block text-xs text-[var(--tu-text-subtle)]">No longer on this checklist</span>}
                      {editable && r.required && !filled && sec.answerOptions[0] && (
                        <button
                          type="button"
                          onClick={() => fillBlockOk(sec, r.assetId)}
                          className="mt-1 text-xs font-semibold text-[var(--tu-text-brand)] hover:underline cursor-pointer"
                          title={`Answer “${sec.answerOptions[0]}” on every question not yet answered for ${r.name}`}
                        >
                          All {sec.answerOptions[0]}
                        </button>
                      )}
                      {touched && !filled && (
                        <span className="block text-[11px] font-semibold text-[var(--tu-on-warning)]">Not finished</span>
                      )}
                    </th>
                    {sec.items.map((it) => {
                      const k = cellKey(it.id, r.assetId);
                      const st = itemStates[k];
                      const finding = !!st?.answer && isPmFinding(st.answer, sec.answerOptions);
                      return (
                        <td key={it.id} className="px-2 py-2 align-top border-b border-[var(--tu-border)]">
                          <div className="flex flex-wrap gap-1" role="group" aria-label={`${r.name}: ${it.label}`}>
                            {sec.answerOptions.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={!editable}
                                onClick={() => editable && setAnswer(k, opt)}
                                aria-pressed={st?.answer === opt}
                                className={`min-h-[32px] px-2 rounded-md border text-xs font-semibold transition-colors ${optionCls(st?.answer === opt, finding)} ${editable ? "cursor-pointer hover:border-[var(--tu-text-brand)]" : "cursor-default"} ${!editable && st?.answer !== opt ? "opacity-40" : ""}`}
                              >
                                {opt}
                              </button>
                            ))}
                            {(editable || st?.remarks) && (
                              <button
                                type="button"
                                onClick={() => setNoteFor(noteFor === k ? null : k)}
                                aria-label={`Remark: ${r.name}, ${it.label}`}
                                title={st?.remarks || "Add a remark"}
                                className={`min-h-[32px] px-1.5 rounded-md text-xs cursor-pointer ${st?.remarks ? "text-[var(--tu-text-brand)]" : "text-[var(--tu-text-disabled)] hover:text-[var(--tu-text-subtle)]"}`}
                              >
                                ✎
                              </button>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>,
                  notes.length > 0 && (
                    <tr key={`${r.assetId}-notes`} className={stripe}>
                      <td colSpan={sec.items.length + 1} className="px-3 pb-2 border-b border-[var(--tu-border)]">
                        <div className="space-y-1">
                          {notes.map((it) => {
                            const k = cellKey(it.id, r.assetId);
                            const st = itemStates[k];
                            return (
                              <label key={k} className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="text-[var(--tu-text-subtle)]">{r.name} · {it.label}:</span>
                                {editable ? (
                                  <input
                                    type="text"
                                    autoFocus={noteFor === k}
                                    value={st?.remarks ?? ""}
                                    onChange={(e) => setRemarks(k, e.target.value)}
                                    placeholder="Remarks"
                                    className="flex-1 min-w-[160px] border border-[var(--tu-border)] rounded-md px-2 py-1 bg-[var(--tu-bg-surface)]"
                                  />
                                ) : (
                                  <span className="italic text-[var(--tu-text-body)]">{st?.remarks}</span>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
        {canRaise && findings.length > 0 && periodLog && (
          <div className="px-4 py-3 border-t border-[var(--tu-border)] space-y-2">
            <p className="text-xs font-bold text-[var(--tu-text-subtle)] uppercase tracking-wide">Findings</p>
            {findings.map(({ row, item, state }) => {
              const raised = (periodLog.workOrders ?? []).filter((w) => w.sourcePmItemId === item.id && w.sourcePmAssetId === row.assetId);
              const live = raised.filter((w) => w.status !== "REJECTED");
              return (
                <div key={cellKey(item.id, row.assetId)} className="text-sm">
                  <span className="font-medium text-[var(--tu-text-heading)]">{row.name}</span>
                  <span className="text-[var(--tu-text-body)]"> — {item.label}: {state.answer}</span>
                  {state.remarks && <span className="text-[var(--tu-text-subtle)] italic"> — {state.remarks}</span>}
                  <div className="tu-finding-action">
                    {raised.map((w) => (
                      <Link key={w.id} href={`/accounts/${accountId}/work-orders/${w.id}`}>
                        {workOrderRef(w.number)} · {workOrderStatusFor(w).label}
                      </Link>
                    ))}
                    {live.length === 0 && (
                      <Link href={raiseWorkOrderHref(accountId, findingDraft({
                        logId: periodLog.id, itemId: item.id, controlNumber: pmControlNumber(periodLog) ?? "this round",
                        question: item.label, answer: state.answer, remarks: state.remarks,
                        assetId: row.assetId, assetName: row.name, gridCell: true,
                      }))}>
                        + Raise work order
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-screen">
      {/* Header */}
      <div className="bg-[var(--tu-bg-surface)] border-b border-[var(--tu-border)] px-4 sm:px-6 py-3 sm:py-4 flex flex-wrap items-center gap-x-4 gap-y-2 sticky top-0 z-10">
        <Link
          href={`/accounts/${accountId}/checklists`}
          className="text-[var(--tu-text-brand)] text-sm font-semibold hover:underline shrink-0"
        >
          ← Checklists
        </Link>
        {/* On a phone the title takes its own line, so a long name and its place
            are read in full instead of squeezed between the links. */}
        <div className="flex-1 min-w-0 basis-full sm:basis-0 order-first sm:order-none">
          <h2 className="text-sm font-bold text-[var(--tu-text-heading)] sm:truncate">{checklist.name}</h2>
          {assignment.asset && (
            <Link
              href={`/accounts/${accountId}/assets/${assignment.asset.id}`}
              className="text-xs text-[var(--tu-text-brand)] hover:underline"
            >
              › {assignment.asset.name}
            </Link>
          )}
          {isGrid && (
            <span className="text-xs text-[var(--tu-text-subtle)]">
              › Grid of {requiredRows.length} asset{requiredRows.length === 1 ? "" : "s"}
              {canManage(user?.role) && rowsEdit === null && (
                <button type="button" onClick={openRowsEdit} className="hover:underline ml-2 cursor-pointer">
                  Edit assets
                </button>
              )}
            </span>
          )}
          {assignment.location && (
            <Link
              href={`/accounts/${accountId}/assets/locations/${assignment.location.id}`}
              className="text-xs text-[var(--tu-text-brand)] hover:underline ml-2"
            >
              · {locationPath(assignment.location)}
            </Link>
          )}
          {canManage(user?.role) && locEdit === null && (
            <button
              type="button"
              onClick={() => setLocEdit(assignment.location?.id ?? "")}
              className="text-xs text-[var(--tu-text-subtle)] hover:underline ml-2 cursor-pointer"
            >
              {assignment.location ? "Change location" : "Set location"}
            </button>
          )}
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold shrink-0 ${freq.cls}`}>
          {freq.label}
        </span>
        {/* Two printouts: a blank form for a round walked with a clipboard and
            keyed in afterwards, and the round as filed — answers, remarks and
            its control number — once one exists for this period. */}
        <Link
          href={`/print/accounts/${accountId}/checklists/${assignmentId}?period=${encodeURIComponent(formatPeriod(selectedDate, schedule))}`}
          target="_blank"
          className="text-sm text-[var(--tu-text-brand)] font-semibold hover:underline shrink-0"
        >
          Print blank
        </Link>
        {periodLog && (
          <Link
            href={`/print/accounts/${accountId}/checklists/${assignmentId}?period=${encodeURIComponent(formatPeriod(selectedDate, schedule))}&log=${periodLog.id}`}
            target="_blank"
            className="text-sm text-[var(--tu-text-brand)] font-semibold hover:underline shrink-0"
            title={dirty ? "Prints what was last saved, not unsaved changes" : undefined}
          >
            Print answered
          </Link>
        )}
        {!isEditing && periodLog && !periodLog.isDraft && (
          <button
            onClick={() => setIsEditing(true)}
            className="text-sm text-[var(--tu-text-brand)] font-semibold hover:underline shrink-0 cursor-pointer"
          >
            Edit
          </button>
        )}
      </div>

      {(() => {
        const waiting = queued[getPeriodStart(selectedDate, schedule).toISOString().slice(0, 10)];
        if (!waiting) return null;
        const at = new Date(waiting.doneAt).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
        return waiting.status === "failed" ? (
          <div role="alert" className="border-b border-[var(--tu-border)] bg-[var(--tu-soft-danger)] text-[var(--tu-on-danger)] px-6 py-3 text-sm flex flex-wrap items-center gap-3">
            <span className="flex-1 min-w-[220px]"><strong>Couldn&apos;t send the answers saved on this phone ({at}).</strong> {waiting.error}</span>
            <button type="button" className="tu-btn-secondary tu-btn-sm" onClick={async () => {
              if (await confirm({ title: "Discard the answers saved on this phone?", message: "They were never sent. What the server has for this round stays as it is.", confirmLabel: "Discard" })) await discardQueued(waiting.id);
            }}>Discard them</button>
          </div>
        ) : (
          <div role="status" className="border-b border-[var(--tu-border)] bg-[var(--tu-soft-warning)] text-[var(--tu-on-warning)] px-6 py-3 text-sm">
            <strong>{waiting.isDraft ? "Saved on this phone" : "Submitted on this phone"} at {at}, not sent yet.</strong>{" "}
            It goes automatically when there&apos;s signal{waiting.isDraft ? "" : ", and counts from the time you finished it"}.
          </div>
        );
      })()}

      {rowsEdit !== null && (
        <div className="bg-[var(--tu-bg-surface)] border-b border-[var(--tu-border)] px-4 sm:px-6 py-3">
          <div className="max-w-xl space-y-2">
            <p className="text-xs font-semibold text-[var(--tu-text-subtle)]">
              Assets on this checklist — every round covers each of them. Rounds already filed keep their answers for any you take off.
            </p>
            <GridAssetPicker assets={siteAssets} value={rowsEdit} onChange={setRowsEdit} />
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={saveRows}
                disabled={rowsSaving || rowsEdit.length === 0 || rowsEdit.length > MAX_GRID_ROWS}
                className="tu-btn-primary text-xs"
              >
                {rowsSaving ? "Saving…" : "Save assets"}
              </button>
              <button type="button" onClick={() => setRowsEdit(null)} className="text-[var(--tu-text-subtle)] hover:underline cursor-pointer">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {locEdit !== null && (
        <div className="bg-[var(--tu-bg-surface)] border-b border-[var(--tu-border)] px-6 py-2 flex flex-wrap items-center gap-2 text-xs">
          <label htmlFor="pm-location" className="font-semibold text-[var(--tu-text-subtle)]">Walked at</label>
          <div style={{ minWidth: 220 }}>
            <WorkLocationSelect id="pm-location" accountId={accountId} value={locEdit} onChange={setLocEdit} />
          </div>
          <button type="button" onClick={saveLocation} disabled={locSaving} className="tu-btn-primary text-xs">
            {locSaving ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={() => setLocEdit(null)} className="text-[var(--tu-text-subtle)] hover:underline cursor-pointer">
            Cancel
          </button>
        </div>
      )}

      {checklist.frequency === CUSTOM_DAYS && assignment.startDate && (
        <div className="bg-[var(--tu-bg-surface)] border-b border-[var(--tu-border)] px-6 py-2 flex flex-wrap items-center gap-2 text-xs text-[var(--tu-text-subtle)]">
          {startEdit === null ? (
            <>
              <span>
                {freq.label}, counted from{" "}
                <strong className="text-[var(--tu-text-body)]">{formatPeriod(new Date(assignment.startDate), { frequency: "DAILY" })}</strong>
              </span>
              {canManage(user?.role) && allLogs.length === 0 && (
                <button
                  type="button"
                  onClick={() => setStartEdit(assignment.startDate!.slice(0, 10))}
                  className="text-[var(--tu-text-brand)] font-semibold hover:underline cursor-pointer"
                >
                  Change
                </button>
              )}
            </>
          ) : (
            <>
              <label htmlFor="pm-start" className="font-semibold">First round from</label>
              <input
                id="pm-start"
                type="date"
                value={startEdit}
                onChange={(e) => setStartEdit(e.target.value)}
                className="border border-[var(--tu-border)] rounded-lg px-2 py-1 text-xs"
              />
              <button type="button" onClick={saveStartDate} disabled={startSaving || !startEdit} className="tu-btn-primary text-xs">
                {startSaving ? "Saving…" : "Save"}
              </button>
              <button type="button" onClick={() => setStartEdit(null)} className="text-[var(--tu-text-subtle)] hover:underline cursor-pointer">
                Cancel
              </button>
            </>
          )}
        </div>
      )}

      {/* Period navigation */}
      <div className="bg-[var(--tu-bg-secondary)] border-b border-[var(--tu-border)] px-6 py-3 flex items-center gap-4">
        <button
          onClick={() => navigate(-1)}
          disabled={atFirstPeriod}
          aria-label="Previous period"
          className="text-2xl text-[var(--tu-text-brand)] hover:text-[var(--tu-on-brand)] font-bold w-8 h-8 flex items-center justify-center disabled:text-[var(--tu-text-disabled)] disabled:cursor-not-allowed cursor-pointer"
        >
          ‹
        </button>
        <div className="flex-1 text-center">
          <p className="text-sm font-bold text-[var(--tu-text-heading)]">{formatPeriod(selectedDate, schedule)}</p>
          <div className="flex items-center justify-center gap-2 mt-1">
            {periodLog ? (
              <>
                <span className="tu-wo-ref">{pmControlNumber(periodLog)}</span>
                <span className={`text-xs font-semibold ${periodLog.isDraft ? "text-[var(--tu-on-warning)]" : "text-[var(--tu-on-success)]"}`}>
                  {periodLog.isDraft ? "Partial" : `Done · ${fmtTime(periodLog.completedAt)}`}
                </span>
                {periodLog.isLate && (
                  <span className="bg-[var(--tu-soft-warning)] text-[var(--tu-on-warning)] text-xs font-bold px-2 py-0.5 rounded-full">Late</span>
                )}
                {periodLog.scannedOnSite === true && (
                  <span className="bg-[var(--tu-soft-success)] text-[var(--tu-on-success)] text-xs font-bold px-2 py-0.5 rounded-full" title="Someone who worked on this round scanned the location's sticker that day">
                    ✓ Scanned on site
                  </span>
                )}
                {periodLog.scannedOnSite === false && (
                  <span className="text-xs text-[var(--tu-text-subtle)]" title="Nobody who worked on this round scanned the location's sticker that day">
                    Not scanned
                  </span>
                )}
              </>
            ) : (
              <span className="text-xs text-[var(--tu-text-subtle)]">No entry</span>
            )}
          </div>
        </div>
        <button
          onClick={() => navigate(1)}
          disabled={atCurrent}
          className="text-2xl text-[var(--tu-text-brand)] hover:text-[var(--tu-on-brand)] font-bold w-8 h-8 flex items-center justify-center disabled:text-[var(--tu-text-disabled)] disabled:cursor-not-allowed cursor-pointer"
        >
          ›
        </button>
      </div>

      {/* History strip — recent occurrences at a glance, click to open one */}
      <div className="bg-[var(--tu-bg-surface)] border-b border-[var(--tu-border)] px-6 py-3">
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs font-bold text-[var(--tu-text-subtle)] uppercase tracking-wide">
            History · last {history.length} {checklist.frequency === CUSTOM_DAYS ? "periods" : freq.label.toLowerCase()}
          </p>
          <p className="text-xs text-[var(--tu-text-subtle)]">{doneCount}/{history.length} completed</p>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {history.map(({ time, date, status }) => {
            const cfg = OCC_CONFIG[status];
            const selected = time === selectedStart;
            return (
              <button
                key={time}
                type="button"
                onClick={async () => {
                  if (time === selectedStart || !(await confirmDiscard())) return;
                  setSelectedDate(date); setError(null); setSaveMsg("");
                }}
                aria-current={selected ? "true" : undefined}
                className={`shrink-0 w-[68px] rounded-lg px-2 py-2 text-center transition-colors cursor-pointer ${cfg.bg} ${
                  selected ? "border-2 border-[var(--tu-text-brand)]" : "border border-[var(--tu-border)] hover:border-[var(--tu-border-strong)]"
                }`}
              >
                <span className={`block w-2 h-2 rounded-full mx-auto mb-1 ${cfg.dot}`} aria-hidden="true" />
                <span className="block text-[11px] font-semibold text-[var(--tu-text-body)] whitespace-nowrap">
                  {shortPeriodLabel(date, schedule)}
                </span>
                <span className={`block text-[10px] font-semibold ${cfg.text}`}>{cfg.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {isEditing && isPastPeriod() && (
        <div className="bg-[var(--tu-soft-warning)] border-b border-[var(--tu-bd-warning)] px-6 py-2.5">
          <p className="text-xs text-[var(--tu-on-warning)] font-semibold">
            This period has already passed — submission will be marked as late.
          </p>
        </div>
      )}

      {/* Sections */}
      <div className="flex-1 p-3 sm:p-6 space-y-4 pb-48">
        {checklist.sections.map((sec) => isGrid ? renderGridSection(sec) : (() => {
          const locked = sectionSubmitted(sec);
          const editable = isEditing && !locked;
          const completedAt = sectionCompletedAt(sec);
          const answeredBy = sectionAnsweredBy(sec);
          const touched = sectionTouched(sec);
          const filled = sectionFilled(sec);

          return (
            <div key={sec.id} className="bg-[var(--tu-bg-surface)] rounded-xl border border-[var(--tu-border)] shadow-sm overflow-hidden">
              {/* Section header */}
              {/* Theme tokens, not a fixed white on the heading colour: that colour
                  turns near-white in dark mode and the title vanished into it. */}
              <div className="bg-[var(--tu-bg-secondary-strong)] border-b border-[var(--tu-border)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-[var(--tu-text-heading)]">{sec.title}</span>
                {completedAt ? (
                  <span className="text-xs font-semibold text-[var(--tu-on-success)]">
                    {locked && "🔒 "}✓ {fmtDateTime(completedAt)}
                    {answeredBy && <span className="font-normal opacity-80"> · {answeredBy}</span>}
                  </span>
                ) : touched ? (
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${filled ? "bg-[var(--tu-soft-success)] text-[var(--tu-on-success)]" : "bg-[var(--tu-soft-warning)] text-[var(--tu-on-warning)]"}`}>
                    {filled ? "Complete" : "Incomplete"}
                  </span>
                ) : null}
              </div>

              {/* Column headers */}
              {/* A table header from sm up; on a phone each answer carries its own
                  label instead, since four columns do not fit beside a question. */}
              <div className="hidden sm:flex items-center border-b border-[var(--tu-border)] bg-[var(--tu-bg-secondary)] px-4 py-2 text-xs font-bold text-[var(--tu-text-subtle)]">
                <div className="flex-1 pr-4">Item</div>
                {sec.answerOptions.map((opt) => (
                  <div key={opt} className="w-20 text-center">{opt}</div>
                ))}
                <div className="flex-1 pl-4">Remarks</div>
              </div>

              {/* Items */}
              {sec.items.map((item, ii) => {
                const state = itemStates[item.id] ?? { answer: "", remarks: "" };
                return (
                  <div
                    key={item.id}
                    className={`flex flex-wrap sm:flex-nowrap items-center px-4 py-3 border-b border-[var(--tu-border)] last:border-0 ${ii % 2 === 1 ? "bg-[var(--tu-bg-secondary)]/50" : ""}`}
                  >
                    <div className="basis-full sm:basis-auto sm:flex-1 sm:pr-4 mb-2 sm:mb-0">
                      <p className="text-sm text-[var(--tu-text-heading)]">{ii + 1}. {item.label}</p>
                      {!editable && state.answeredAt && (
                        <p className="text-xs text-[var(--tu-text-subtle)] mt-0.5">Answered {fmtTime(state.answeredAt)}</p>
                      )}
                      {/* A finding on a submitted round: its job, or a way to
                          raise one. Nothing is raised automatically. */}
                      {canRaise && locked && isPmFinding(state.answer, sec.answerOptions) && periodLog && (() => {
                        const raised = (periodLog.workOrders ?? []).filter((w) => w.sourcePmItemId === item.id);
                        const live = raised.filter((w) => w.status !== "REJECTED");
                        return (
                          <div className="tu-finding-action">
                            {raised.map((w) => (
                              <Link key={w.id} href={`/accounts/${accountId}/work-orders/${w.id}`}>
                                {workOrderRef(w.number)} · {workOrderStatusFor(w).label}
                              </Link>
                            ))}
                            {live.length === 0 && (
                              <Link href={raiseWorkOrderHref(accountId, findingDraft({
                                logId: periodLog.id, itemId: item.id, controlNumber: pmControlNumber(periodLog) ?? "this round",
                                question: item.label, answer: state.answer, remarks: state.remarks,
                                assetId: assignment.asset?.id ?? null, assetName: assignment.asset?.name ?? null,
                              }))}>
                                + Raise work order
                              </Link>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                    {sec.answerOptions.map((opt) => (
                      <div key={opt} className="sm:w-20 flex sm:justify-center mr-2 sm:mr-0">
                        {/* The whole option is the target — at least 44px tall on a
                            phone, with its label beside the dot there. */}
                        <button
                          type="button"
                          onClick={() => editable && setAnswer(item.id, opt)}
                          disabled={!editable}
                          aria-pressed={state.answer === opt}
                          aria-label={`${opt}: ${item.label}`}
                          className={`flex items-center gap-2 min-h-[44px] sm:min-h-0 px-2 sm:px-0 rounded-lg ${editable ? "cursor-pointer" : "cursor-default"}`}
                        >
                          <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors shrink-0 ${
                            state.answer === opt
                              ? "border-[var(--tu-text-brand)]"
                              : "border-[var(--tu-border-strong)]"
                          } ${editable ? "hover:border-[var(--tu-text-brand)]" : ""}`}>
                            {state.answer === opt && (
                              <span className="w-2.5 h-2.5 rounded-full bg-[var(--tu-text-brand)]" />
                            )}
                          </span>
                          <span className="sm:hidden text-sm text-[var(--tu-text-body)]">{opt}</span>
                        </button>
                      </div>
                    ))}
                    <div className="basis-full sm:basis-auto sm:flex-1 sm:pl-4 mt-1 sm:mt-0">
                      {editable ? (
                        <input
                          type="text"
                          value={state.remarks}
                          onChange={(e) => setRemarks(item.id, e.target.value)}
                          placeholder="Remarks"
                          aria-label={`Remarks: ${item.label}`}
                          className="w-full text-sm border border-[var(--tu-border)] rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[var(--tu-text-brand)]/30 bg-[var(--tu-bg-surface)]"
                        />
                      ) : (
                        <span className="text-sm text-[var(--tu-text-subtle)] italic">{state.remarks || "—"}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })())}
      </div>

      {/* Footer — sticky submit bar */}
      {isEditing && (
        // Clears the desktop sidebar (256px, from lg) and nothing below it: a phone
        // has no sidebar, and the old fixed 240px offset slid this over the form.
        <div className="fixed bottom-0 left-0 lg:left-64 right-0 z-20 bg-[var(--tu-bg-surface)] border-t border-[var(--tu-border)] px-4 sm:px-6 py-3 sm:py-4 shadow-lg">
          <div className="max-w-4xl mx-auto space-y-3">
            {/* Progress */}
            <div className="flex items-center gap-3">
              <div className="flex-1 h-2 bg-[var(--tu-bg-secondary-strong)] rounded-full overflow-hidden">
                <div
                  className="h-2 bg-[var(--tu-text-brand)] rounded-full transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="text-xs text-[var(--tu-text-subtle)] font-semibold whitespace-nowrap">
                {isGrid ? `${blocksDone}/${blocksTotal} asset sections done` : `${completeCount}/${total} sections complete`}
              </span>
            </div>

            {incompleteTitles.length > 0 && (
              <p className="text-xs text-[var(--tu-on-warning)] bg-[var(--tu-soft-warning)] rounded-lg px-3 py-2">
                {isGrid ? "Half-answered rows (won’t be saved) in" : "Incomplete (won’t be saved):"} {incompleteTitles.join(", ")}
              </p>
            )}
            {saveMsg && (
              <p className="text-xs text-[var(--tu-on-success)] bg-[var(--tu-soft-success)] rounded-lg px-3 py-2 font-semibold">{saveMsg}</p>
            )}
            {error && (
              <p className="text-xs text-[var(--tu-on-danger)] bg-[var(--tu-soft-danger)] rounded-lg px-3 py-2">{error}</p>
            )}

            <div className="flex gap-3">
              <Link
                href={`/accounts/${accountId}/checklists`}
                className="px-5 py-2.5 border border-[var(--tu-border)] text-[var(--tu-text-body)] rounded-lg text-sm font-semibold hover:bg-[var(--tu-bg-secondary)] transition-colors"
              >
                Cancel
              </Link>
              <button
                onClick={handleSubmit}
                disabled={submitting || !anyBlock}
                className="flex-1 bg-[var(--tu-fill-brand)] text-white py-2.5 rounded-lg text-sm font-semibold hover:bg-[var(--tu-fill-brand-strong)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {submitting ? "Saving…" : completeCount < total ? "Save Partial" : "Submit Checklist"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
