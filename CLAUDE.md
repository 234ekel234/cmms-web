# CLAUDE.md

## Project Overview

This is the **web frontend** for FMI HANNI (Hub for Asset Needs, Notices & Inspections — a CMMS). It is a Next.js 16 app with Tailwind CSS, targeting managers, supervisors, technicians and
clients on desktop browsers. It talks to the shared Express REST API.

## Development Commands

```bash
npm install
npm run dev       # Start dev server (port 3001)
npm run build     # Production build
npm run lint      # ESLint check
npm test          # Vitest: the pure rules in lib/ (test/*.test.ts)
```

**Unit tests** cover the rules the UI shares with the API — work-order states and moves,
route access, PM periods, asset search, CSV. `test/mirrors.test.ts` imports the backend's own
helpers from `../backend` and checks the web copies agree (transitions, closed / settled,
default due days, PM periods over two years of days, control numbers); it skips when the
backend is not beside the web folder, as in CI. Change a mirrored rule on both sides.

## Environment

Create `.env.local`:
```
NEXT_PUBLIC_API_URL=http://localhost:3000/api   # dev
# NEXT_PUBLIC_API_URL=https://cmms-api.servicemasterph.com/api  # production (droplet: .env.production.local)
```

## Architecture

- **Framework:** Next.js 16 (App Router), React 19
- **Styling:** Tailwind CSS
- **HTTP:** Axios via `lib/api.ts` — attaches JWT from localStorage automatically
- **Auth:** JWT stored in localStorage; `lib/auth.ts` handles session helpers
- **Routing:** App Router file-based — `(auth)/` group for login, `(dashboard)/` group for protected pages

## Folder Structure

```
app/
  (auth)/           # Login page (no sidebar)
    login/
  (dashboard)/      # Protected pages (with sidebar + topbar layout)
    page.tsx        # Dashboard / home
    accounts/
    work-orders/
    assets/
    reports/
lib/
  api.ts            # Axios instance with auth interceptor
  auth.ts           # Session helpers (getUser, saveSession, clearSession)
components/         # Shared UI components (Sidebar, Topbar, etc.)
types/              # Shared TypeScript types
```

## Roles

`lib/rbac.ts` mirrors `backend/helpers/roles.js` and must be kept in step with it. Two things
in it are load-bearing:

- **`canManage` means "may administer the account"** — eight pages ask it, and every one of
  them means the asset register, the schedule, attendance, checklists, training or the roster.
  A technician needs controls on their *own job*, which is a different question:
  `canWorkOnJob`. Widening `canManage` instead drew Edit and Archive buttons on all eight,
  every one of which the API answers 403.
- **Ordering inside `rolesForPath` matters.** Every STAFF-only case must come *before* the
  technician narrowing, or it becomes unreachable — which once handed the checklist assign and
  fill-in forms to CLIENT while adding an unrelated role.

`ROLE_HOME.TECHNICIAN` is `/today`, not `/` — the dashboard is the account at a glance,
which is exactly what a technician does not get. **Today** (`app/(dashboard)/today`, `GET /me/today`,
backend `helpers/myDay.js`) is their day: open jobs in one urgency bucket each (in progress, on hold,
overdue, due today, this week, later), the PM rounds still to do on their sites (the 08:00 reminder's
`checklistStanding`), and their own shifts for 14 days (dated entries + weekday rules, rostered sites
only). The page groups and formats; the API decides the buckets.

## PM checklists

`rolesForPath` splits `/accounts/<id>/checklists/<sub>` in two, and the order
matters as much as the split: `assign` returns `STAFF`, any other sub-path
returns `FIELD_STAFF`, and **both sit above the technician narrowing** — put
either underneath it and the line becomes unreachable, which is how the assign
form was once handed to CLIENT.

The list page draws the same line in its own gating: `canSchedule`
(`canManage`, staff) guards Assign and Remove, `canFillIn`
(`hasRole(role, FIELD_STAFF)`) decides whether a card links to the fill-in form.
Asking `canManage` for both is what kept technicians off a form the API was
already willing to accept from them.

Answers carry their own attribution: `PMLogItem.answeredByName` is per answer,
distinct from `PMLog.performedByName` (who filed the round). It is **optional in
the type on purpose** — the API withholds it from clients — so anything
rendering it must tolerate its absence rather than assume a name. The fill-in
page shows it per section, and says "N people" rather than picking one when a
draft was finished by somebody else.

**Grid checklists** (`../PM_ASSET_GRID.md`): a round's answers are keyed by `cellKey(itemId,
assetId)` from `lib/pmGrid.ts` — the question alone on an ordinary checklist, question × asset
on a grid — and the fill-in page's section rules work on *blocks* (one section for one row), so
an ordinary checklist is simply the one-row case. `gridRows` decides which rows show and which a
round must cover. Anything new that reads or writes answers must key them the same way, or a
grid's twenty answers to one question collapse into one.

## Work orders

Two list routes (`/work-orders` across accounts, `/accounts/[id]/work-orders` for one site)
and a full detail page. Both lists default to **Queue** — `WorkOrderQueue` on the left,
`WorkOrderDetailPanel` on the right — with `↑ / ↓` and `j / k` walking the rail. Two things
about it are load-bearing:

- **The pane and the rail must agree on what exists.** `openOrder` resolves from the
  *filtered, sorted* list, never the raw one. Narrowing the queue past the open order has
  to close the pane — otherwise the detail keeps showing a job the rail no longer lists,
  and acting on it changes something the user cannot see.
- **Filtering is two axes.** `passesFilters(order, statuses, flags)` in `lib/workOrders.ts`
  ANDs them, and an empty set on either narrows nothing. Overdue and awaiting-sign-off are
  *not* statuses — they are conditions that can be true at several statuses at once, which
  is exactly why the old single tab bar could not express them together.

`lib/workOrders.ts` mirrors `backend/helpers/workOrderApproval.js` and decides what to
*offer*, never what to allow. `STAFF_TRANSITIONS` omits the client's two moves out of
`COMPLETED` on purpose. Nothing here should draw a control the API answers 403 (or, worse,
silently ignores — `priority` is non-nullable with `@default(MEDIUM)`, so there is no
"None" to offer).

Status and priority pills come from `lib/statuses.ts`. Both lists once kept private copies
and had already drifted on `REQUESTED`.

Three things the full record and the pane share:

- **Review and sign-off.** `awaitingReview` (completed, not yet verified) drives the
  **Awaiting review** filter, the Verified step in the pipeline and "Verify work"; a client is
  offered Approve / Send back only on *verified* work (`awaitingClient`) — offering it before
  review draws a button the API answers 403.
- **History** (`/work-orders/:id/history`) renders at the foot of the full page and collapsed in
  the pane; the API has already filtered it for the caller, so the page draws what it is given.
- **Survey.** `components/ClientSurvey.tsx` — `SurveyForm` for a client on `surveyable()` work
  (portal, job page, pane), `SurveyResult` for staff. `survey` is optional in the type on
  purpose: only staff receive scores; everyone gets `surveyDone`. Reports → Client
  satisfaction (`reports/client-satisfaction`) lays out `GET /reports/client-satisfaction`
  and computes nothing itself.

**Linked work** (`components/WorkOrderLinks.tsx`, `lib/linkedWorkOrders.ts`): the full page and
the pane show the checklist finding a job came from, the job it follows and its follow-ups, and
offer **Raise follow-up** on finished work. A submitted checklist round shows each finding's job, or
**+ Raise work order**. Both are plain links to the site's work-order page with a `raise=1` draft in
the URL, which opens the ordinary New Work Order form filled in and linked; the form reads it once.
`isPmFinding` mirrors the backend's positional rule. The checklist page takes `?period=` to open a
round.

The full page's **Edit** form (staff, unsettled jobs) covers title, description and asset as
well as priority, due date, category and estimate. It loads the site's live assets on first
open and keeps the current asset offered even if it has since been archived; save errors are
shown, not swallowed.

## Offline (releases 1–4: reading, PM rounds, job updates, status and clock)

Pages and their data open without signal. PM rounds, a job's steps, updates (with photos), file
uploads, and starting / pausing / resuming / holding / completing a job can be done offline.
Accepting, rejecting, assigning and signing off still need a connection.
- **Pages:** `public/sw.js` keeps the app's code (`/_next/static`, cache-first) and every page
  opened (network-first, 6 s, then the saved copy, then `public/offline.html`). Pages are the same
  shell for everyone; nothing personal is stored there. It never touches the API (another origin)
  or Next's RSC requests (offline they fail and Next falls back to a full load, served from the
  saved page). Bump `VERSION` when its rules change. Registered for every signed-in session
  (`lib/offline.ts`, production only).
- **Data:** `lib/api.ts` saves every successful JSON GET to IndexedDB (`lib/offlineData.ts`, per
  user, 14 days, 500 entries) and answers a GET that got **no response** from that copy, with an
  `x-hanni-saved-at` header. GETs time out at 15 s so one bar of signal falls back rather than hangs.
  `clearSession` wipes it: a shared phone must not show the last person's jobs.
- **Warming:** Today (when it came from the server) fetches each listed job's and round's reads and
  asks the worker to save their pages (`warmPages`), at most every 30 min, 25 of each.
- **Telling people:** `components/OfflineBar.tsx` under the top bar: offline, how old the oldest
  shown copy is, changes need a connection. `errorMessage` says "You're offline" for a write that
  got no answer.
- **PM rounds offline (release 2):** a round save that gets no answer goes to the outbox
  (`lib/offlineOutbox.ts`, IndexedDB store `outbox`, one entry per person × round × period, newest
  replaces) with `doneAt` = the phone's time. `syncOutbox` sends it on load, on `online` and on any
  request that reaches the server (`lib/offline.ts`, debounced). A 409 naming someone's **draft** is
  merged (`mergeAnswers`: theirs kept, this phone's wins where both answered) and PUT; a round
  **already submitted** is never overwritten — the entry is marked failed with the reason. The form
  shows the phone's answers over the server's and a waiting / couldn't-send banner; OfflineBar and
  Today show what is waiting. Not wiped by `clearSession` (a lapsed session must not lose work);
  `logout` asks first when anything is unsent.
- **Job updates offline (release 3):** the outbox also holds `step` (latest tick per step wins),
  `comment` (body, internal flag, photos as Blobs, shrunk by `shrinkPhoto`) and `upload` (any
  attachment parent, via `components/Attachments.tsx`). Comments and uploads carry `doneAt`; the API
  dates them by it (`createdAt`), so the thread reads in the order things happened. The job page
  overlays waiting ticks on the steps, lists waiting updates above the thread with Discard, and
  re-reads the job when one is sent. Anything refused (step deleted, job reassigned — 404) is marked
  failed with the reason, never retried blindly. The queue pane's composer is not wired; technicians
  post from the job page.
- **Status and clock offline (release 4):** `jobAction` entries (a status move to IN_PROGRESS /
  ON_HOLD / COMPLETED, or the clock's pause / resume) with `doneAt`. The job page shows the job
  **as it will be** (`projectJob`, applied in `fetchOrder` over the server's or saved copy), so moves
  can be chained offline; a banner lists them. The API bounds each time by the job's own history
  (`clockEventFloor`: nothing before its last recorded event — 409 otherwise), caps a stretch over
  16 h, writes the history line at the time it happened with "done offline at …, sent …", and sets
  `WorkOrder.offlineRecordedAt`, shown to staff in the man-hours box. One refused move fails the
  later moves for that job in the same sync.

## Notifications on this device (web push)

`lib/webPush.ts` + `public/sw.js`, the switch in `components/BrowserNotifications.tsx` (Settings).
Browser permission belongs to the site, not the person, so the subscription is remembered against
the user who made it (`hanni.webpush.user` in localStorage). `syncPush` (AuthContext, on load)
re-attaches it to the current sign-in, or unsubscribes when someone else is signed in. `dropPush`
runs first in `logout`, capped at 2.5 s. iPhone only offers push from the Home Screen app
(`isIosBrowserTab`). The card hides itself when the API has no VAPID keys. `sw.js` has no fetch
handler on purpose: it only shows notifications and opens their page.

## Auth Flow

1. User logs in via `POST /api/auth/login`
2. Token + user info saved to localStorage via `saveSession()`
3. Axios interceptor attaches token to every request
4. 401 response → clears session and redirects to `/login`, carrying the API's reason ("signed
   out after a long time away") for the login page — **except on `/auth/*` calls**, where a 401
   is a wrong password and must stay on the form. Sign-out calls `POST /me/sign-out` first so
   the token dies on the server; Settings → Signed-in devices lists and ends sessions.
5. Protected pages check `isLoggedIn()` on mount and redirect if not authenticated

## Site tabs, lists and wording

- **Site tab bar** (`app/(dashboard)/accounts/[accountId]/layout.tsx`): Overview, Work Orders,
  Assets and PM Checklists are pinned; Maintenance / Workforce / More are dropdowns, and a
  dropdown holding the current page is labelled with that page. `members` is shown as
  **Site Access** (under More); **Locations** (`assets/locations`) is under More too, and the
  most specific matching path is the active tab, so the pinned Assets tab stays dark there; staff land on Overview, clients and technicians on Work Orders.
  Paths are unchanged, so `rbac.ts` and the mobile app need nothing; the mobile app uses the
  same labels (`frontend/constants/siteSections.ts`).
- **Long lists page in the browser**: `components/Pager.tsx` (`usePaging(items, resetKey)` +
  `<Pager>`), over a list already filtered and sorted. Pass a `resetKey` built from the search
  and filters so a narrowed list goes back to page 1. Used by both asset lists.
- **Asset search** is one rule, `assetMatchesSearch` in `lib/assetSearch.ts`: every word, any
  order, across name, code, brand, model, serial, category, status, ownership, location path
  (and site); a one-letter word must start a word.
- **Plain words on screen**: say what a state means to the reader ("On a job now", "Started,
  not submitted", "Not done yet", "done this period"), not the field behind it.
- `lib/api.ts` keeps a hard `window.location.href` redirect in its axios interceptor on
  purpose (outside React; a fresh page is wanted), with the lint rule disabled on that line.

## Loading data in effects

Lint is blocking in CI, and `react-hooks/set-state-in-effect` flags an effect that calls a
loader which sets state — even after an `await`. Start loads with
`useEffect(() => startLoad(fetchData), [fetchData])` (`lib/startLoad.ts`): the loader runs a
microtask later, and it may take an `isCancelled` argument to drop a slow answer for the
record just left. Declare the loader with `useCallback` *above* the effect; a plain
`async function` below it is the "accessed before declared" error the backlog was made of.
State derived from props or other state is set during render with a "last seen" guard (the
checklist fill-in page, the account layout's menu), not in an effect.

## Filled brand controls

White text on a brand-coloured fill (primary buttons, active pills and filters, the avatar, the
pager's current page) uses **`--tu-fill-brand` / `--tu-fill-brand-strong`**, never
`--tu-text-brand`. The latter is a *text* colour and is lightened in dark mode, where white on it
measured 2.5:1; the fill tokens keep white at ≥4.8:1 in both themes. Dots, bars and other fills
with no text on them may keep `--tu-text-brand`.

## Phone widths

Every page was checked at 390px (27 Oct 2026). Rows of controls use `tu-page-actions` (wraps),
wide tables sit in `tu-scroll-x` (scrolls, and is positioned so an absolutely placed
`tu-sr-only` header inside cannot widen the page), create forms use `tu-form-grid` /
`tu-span-2` (one column on a phone), and site pages pad `px-4 py-5 sm:p-8`.

## Printing

Everything printable lives under `app/(print)/print/` — its own route group, so it renders
with `AuthProvider` but without the sidebar and top bar, and `print.css` names its colours
outright because paper is white whatever the screen theme is. `rolesForPath` opens `/print`
to every role: each sheet reads through the same endpoint as its screen page, and the API
decides who gets it.

- **Job sheet** (`/print/work-orders/<id>`, and `?ids=a,b` for one per page — the lists'
  "Print N" sends whatever the filters are showing, capped at `MAX_BATCH_PRINT`). Built from
  `components/print/WorkOrderSheet.tsx`. **No cost on paper, for any role** — parts print by
  quantity; a sheet handed around a site cannot be recalled.
- **PM checklist form** (`/print/accounts/<id>/checklists/<assignmentId>?period=`) prints
  **blank** for a round walked with a clipboard, or **answered** with `&log=<round id>` — the
  round as filed, under its control number (`lib/pmControlNumber.ts`). A submitted round's
  answers cannot be rewritten, so its copy cannot go stale; a draft can, so it prints under a DRAFT
  mark. The toolbar switches between the two.
- **Asset QR labels** (`/print/accounts/<id>/assets/labels`, `?asset=` or `?location=`).
  The QR encodes the asset page's URL and is drawn locally by `qrcode`. A filter rather than
  an id list, so a large register is not a URL too long to send. Geometry is Avery L7160
  under `@page labels`.
- **Location stickers** (`/print/accounts/<id>/locations/labels`, `?location=` for one,
  `?under=` for a building and its floors). Same sheet; the QR encodes `/r/<reportCode>`
  (`app/r/[code]`, outside the signed-in app): signed in it goes on to the location page with
  `?scan=1` (the visit is recorded), signed out it shows the public report form when the site
  allows it, else a sign-in button. Sign-in comes back to a scanned page through `?next=`
  (`loginUrl` / `nextAfterLogin` in `lib/auth.ts`).


- **Reports** print in place, not from a print route: **Save as PDF** on the four report
  pages (`components/ReportPrint.tsx`). `PrintReportHeader` is the paper-only letterhead
  (scope, dates, who generated it), `tu-no-print` hides controls, and the button lifts dark
  mode for the print. The rules are "Reports as PDF" in `globals.css`. In place means the PDF
  is exactly the period and sites on screen.

`components/print/SheetParts.tsx` holds the letterhead, cells and signature blocks the
sheets share. CSV downloads go through `lib/csv.ts` (byte-order mark for Excel, and a
leading `'` on cells that would otherwise run as formulas).
