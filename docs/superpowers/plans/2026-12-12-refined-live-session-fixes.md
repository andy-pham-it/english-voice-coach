# Refined Live Session Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix transcript loss/duplication, extraction ordering, due-vocab ordering, usage reporting, rebrief context, reachable Live model fallback, Session unmount leaks, and add extraction-authoritative mode scoring.

**Architecture:** Keep the existing Live API, brief, extraction, and storage shape. Harden the client flush cursor with closed-turn semantics and a single in-flight lock, make server event appends idempotent per client line, add pure helpers for flush/usage/recent-turn selection so they are unit-testable without React or a DB, and only then layer rebrief context, model fallback, unmount cleanup, and scoring.

**Tech Stack:** TypeScript, React, Vitest, Hono, Drizzle ORM/PostgreSQL, Gemini Live API ephemeral tokens, Gemini/Groq extraction providers.

**Spec:** `docs/superpowers/specs/2026-12-12-refined-live-session-fixes-design.md`

## Global Constraints

- Brief total stays ≤1000 tokens; section budgets remain rules 250, profile 300, state 250, recall 120, today 80 unless a task explicitly introduces a tested rebrief variant.
- Every coach-mode rules string stays ≤250 tokens by `estimateTokens`.
- Server imports keep the `.js` suffix convention.
- Extraction JSON must remain valid for Groq strict `json_schema` and Gemini `responseSchema` (Gemini path strips `additionalProperties` in `server/extract/providers.ts`).
- DB changes go through `npm run db:generate`; never hand-add a migration SQL file without its journal entry and snapshot.
- Extraction is the sole authoritative stored score. No live spoken score is stored or shown as the result.
- Reflex model answers, if stored, use their own field; never reuse `tomorrow[]`.
- Repository content stays English. Chat to the user stays Vietnamese.

## Review Focus

- A periodic flush sends a still-growing merged turn and the tail is lost after `sentRef` advances — Task 1 pins closed-line flushing and a final flush.
- A failed flush restores `sentRef` across a concurrent successful flush, or a timeout-after-insert retry duplicates turns — Tasks 1–2 pin one in-flight flush and server-side per-line idempotency.
- Rebrief clipping keeps the head and drops the newest turns — Task 4 pins tail-preserving recent-turn selection.
- StrictMode cleanup disconnects a single-use-token socket and remount reconnects with the consumed token — Task 6 pins reuse/grace-disconnect ownership.
- Live minute-8 spoken scoring and extraction scoring disagree — Task 7 makes extraction authoritative and removes spoken scoring from rules.

---

### Task 1: Closed-line flush cursor, single-flight lock, final-flush retry

**Files:**
- Create: `src/sessionFlush.ts`
- Create: `src/sessionFlush.test.ts`
- Modify: `src/live.ts` (`LiveHandlers`, `handle()` turnComplete branch)
- Modify: `src/App.tsx` (`Line`, `append`, `flush`, `end`, connect handlers, latency pending)
- Modify: `src/api.ts` (`TurnEvent` gains optional `key`)

**Interfaces:**
- Consumes: existing `Line { id, role, text, createdAt }` local to `src/App.tsx:244-249`; `LiveSession` handlers in `src/live.ts:23-40`.
- Produces:
  - `LiveHandlers.onTurnComplete?: () => void`, fired for every `sc.turnComplete` regardless of duplex/PTT.
  - `Line.closed: boolean` and `Line.key: string` (stable per line, derived from session id + line id at flush time; simpler: `key` assigned when the line is created as `String(seq)` and the client prefixes the session id when sending).
  - `selectFlushable(lines: Line[], opts: { final: boolean }): Line[]` in `src/sessionFlush.ts` — returns the closed prefix only; with `final: true` returns all lines including the open tail.
  - `closeLastLine(lines: Line[]): Line[]` — marks the last element closed without mutating the input array elements in place.
  - `takePendingFirstWord(pending: { ms: number; at: number } | null, now: number): number | null` — returns the ms and clears conceptually when fresh (≤60_000 ms old), otherwise null.

- [ ] **Step 1: Write failing tests**

In `src/sessionFlush.test.ts`, test:
- `selectFlushable` on lines `[closed user, open assistant]` returns only the closed prefix; with `final: true` returns both.
- `closeLastLine` marks only the last line closed and does not mutate the original line object.
- A role change closes the previous line: model the App rule as a pure case in this file by exporting `appendLine(lines, line): Line[]` that closes the prior last line when `role` changes or the prior line is closed, merges text only into an open same-role last line, and otherwise appends. Test all three branches.
- `takePendingFirstWord` returns a fresh value and returns null for an empty or >60s-old pending value.

- [ ] **Step 2: Run tests to verify RED**

Run: `npx vitest run src/sessionFlush.test.ts`
Expected: FAIL — module/functions not found.

- [ ] **Step 3: Implement `src/sessionFlush.ts`**

Export `Line` type from this file instead of keeping it local to `App.tsx` (App imports it), plus `appendLine`, `closeLastLine`, `selectFlushable`, `takePendingFirstWord`. Keep the merge rule identical to current behavior except a closed last line is never merged into.

- [ ] **Step 4: Wire `src/live.ts`**

Add `onTurnComplete?: () => void` to `LiveHandlers`. In `handle()`, when `sc.turnComplete` is present, call `onTurnComplete` unconditionally (keep the existing PTT-only `onStatus('ready')` behavior).

- [ ] **Step 5: Wire `src/App.tsx` flush**

Replace the `flush` implementation:
- Add `flushInFlightRef = useRef<Promise<void> | null>(null)`. If a flush is in flight, return that same promise instead of starting a second send.
- Snapshot `selectFlushable(linesRef.current, { final })`; during periodic flush `final=false`, during `end()` `final=true`.
- Build turns from the snapshot only. For each user turn, attach latency from `takePendingFirstWord` semantics: replace `latenciesRef` FIFO with `pendingFirstWordRef = useRef<{ ms: number; at: number } | null>(null)`; `onFirstWord` overwrites it; a newly created user line consumes it, a merged chunk does not.
- Advance `sentRef` only after `api.events` resolves, and set it to the snapshot's last sent line index + 1, never to `linesRef.current.length` blindly.
- On failure, do not touch `sentRef`; clear the in-flight promise in `finally` so the next flush retries the same snapshot.
- `append` delegates to `appendLine`. `onTurnComplete` handler calls `closeLastLine` via `setLines`.

- [ ] **Step 6: Wire `end()` failure behavior**

`end()` calls `flush({ final: true })`; on failure it retries once. If both attempts fail: set the Vietnamese error `Chưa gửi được đoạn cuối — bấm “Kết thúc” để thử lại.`, reset `ending` to false and `autoRef.current.ended` to false, and return **without** disconnecting or calling `api.end`. Only after a successful final flush may it disconnect and call `api.end`.

- [ ] **Step 7: Run tests GREEN**

Run: `npx vitest run src/sessionFlush.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 8: Commit**

```bash
git add src/sessionFlush.ts src/sessionFlush.test.ts src/live.ts src/App.tsx src/api.ts
git commit -m "fix: flush only closed transcript turns"
```

### Task 2: Server event idempotency, extraction order, due ordering

**Files:**
- Modify: `server/db/schema.ts` (`turns` table, lines 97-121)
- Create via generate: `drizzle/0007_*.sql` + journal/snapshot (command output, not hand-written)
- Modify: `server/session/service.ts` (`appendEvents`, `getRecap`, `getContext`)
- Modify: `server/extract/run.ts` (`extractAndStore` orderBy, line 346)
- Modify: `src/api.ts` (`TurnEvent.key?: string`)
- Test: `tools/verify-api.ts` (append duplicate-key case), `npx tsx tools/verify-extract.ts`

**Interfaces:**
- Consumes: `TurnEvent` from Task 1 (`key` optional for backwards compatibility).
- Produces: `turns.turnKey: text('turn_key')` nullable column with unique index `turns_session_key_idx` on `(sessionId, turnKey)`; `appendEvents` inserts with `onConflictDoNothing` on that target so retried batches insert zero new rows for known keys; return value `turns` counts rows actually inserted.
- Produces ordering fix: `extractAndStore` orders by `turns.id asc`; `getRecap` due query and `getContext` due query order by `sql\`${vocab.nextReview} asc nulls last\``, then `desc(vocab.count)`, keeping their existing selects and limits (3 and 10).

- [ ] **Step 1: Add failing checks first**

Add to `tools/verify-api.ts` a case in the existing events section: post the same batch twice with identical `key` values (e.g. `dup-a`, `dup-b`) and assert the second response reports `turns: 0` new inserts and session detail still shows each text once. Run it and confirm it FAILs/duplicates before the schema change.

- [ ] **Step 2: Schema change**

Add to `turns`:
```ts
turnKey: text('turn_key'),
```
and to the table extras: `uniqueIndex('turns_session_key_idx').on(t.sessionId, t.turnKey)`. Run `npm run db:generate` and inspect the generated SQL/journal/snapshot before continuing.

- [ ] **Step 3: `appendEvents` idempotent insert**

Map each row with `turnKey: t.key ?? null`, insert with `.onConflictDoNothing({ target: [turns.sessionId, turns.turnKey] })` and `.returning({ id: turns.id })`; return `turns: inserted.length`. Rows without a key keep the old behavior.

- [ ] **Step 4: Ordering fixes**

In `server/extract/run.ts`: `.orderBy(turns.id)`.
In `server/session/service.ts` `getRecap` and `getContext`: replace `.orderBy(desc(vocab.count))` on the due queries with `.orderBy(sql\`${vocab.nextReview} asc nulls last\`, desc(vocab.count))`. Do not touch the mistakes ordering in either function.

- [ ] **Step 5: Client sends keys**

In `src/App.tsx` flush snapshot mapping, set `key: \`${started.id}:${l.id}\`` on every turn. No other client change in this task.

- [ ] **Step 6: Verify**

Run: `npm run db:migrate && npx tsx tools/verify-api.ts && npx tsx tools/verify-extract.ts && npx vitest run && npx tsc --noEmit`
Expected: verify-api new duplicate case PASS; verify-extract passes except the two known local-DB pollution assertions documented in the spec history (`câu tomorrow vào danh sách đến hạn của brief`, `cụm đã dùng leo bậc 4 → 4, hẹn 30 ngày` on a polluted dev DB) — record actual output in the ledger, do not hide failures.

- [ ] **Step 7: Commit**

```bash
git add server/db/schema.ts server/session/service.ts server/extract/run.ts src/App.tsx src/api.ts drizzle tools/verify-api.ts
git commit -m "fix: make event appends idempotent and align turn/vocab ordering"
```

### Task 3: Client usage deltas

**Files:**
- Create: `src/usageDelta.ts`
- Create: `src/usageDelta.test.ts`
- Modify: `src/App.tsx` (onUsage handler, flush payload, reconnect reset)

**Interfaces:**
- Consumes: `LiveUsage` from `src/live.ts:17-21`; `live.audioSeconds` getter (`src/live.ts:96-98`); server `UsageEvent` already accepted by `appendEvents`.
- Produces: `createUsageTracker()` returning `{ onUsage(u: LiveUsage, audioSec: number): void; reset(): void; takeDelta(): { audioSec: number; tokens: number }; commitDelta(d): void }` semantics implemented as a small class or closure:
  - stores latest cumulative `totalTokens` and latest `audioSec`;
  - `takeDelta()` computes non-negative deltas vs committed baselines;
  - baselines advance only via `commitDelta` after a successful events request;
  - `reset()` zeroes the cumulative token observation (new socket) but keeps committed baselines;
  - usage stamped with an older socket generation is ignored: tracker holds `generation`, `reset()` increments it, and `onUsage(u, gen)` drops stale generations.

- [ ] **Step 1: Write failing tests**

Cover: first delta equals observed values; second call with same cumulative values yields 0/0; failed send (no commit) replays the same delta; after `reset()`, a lower cumulative total yields 0 tokens rather than negative; stale-generation usage is ignored.

- [ ] **Step 2: Run RED**

Run: `npx vitest run src/usageDelta.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `src/usageDelta.ts`**

- [ ] **Step 4: Wire `src/App.tsx`**

Replace `onUsage: () => undefined` with a handler that forwards `live.audioSeconds` and the current generation. Keep a generation ref incremented in `resumeLive`/rebrief reconnect paths and call `tracker.reset()` there. In `flush`, call `takeDelta()` before the request, include `usage` in the `api.events` payload only when either delta > 0, and `commitDelta` only after success. The final flush in `end()` uses the same path, so the last delta is sent before `api.end`.

- [ ] **Step 5: Verify**

Run: `npx vitest run src/usageDelta.test.ts && npx tsc --noEmit && npx tsx tools/verify-api.ts`
Expected: PASS; verify-api usage-daily case still green.

- [ ] **Step 6: Commit**

```bash
git add src/usageDelta.ts src/usageDelta.test.ts src/App.tsx
git commit -m "feat: report live usage deltas from the client"
```

### Task 4: Current-session recent turns in rebrief brief

**Files:**
- Modify: `server/memory/brief.ts` (`ComposeOptions`, `composeBrief`, new pure helper)
- Modify: `server/session/service.ts` (`rebrief`)
- Test: `server/memory/brief.test.ts` (new describe block)

**Interfaces:**
- Consumes: turns rows `{ role, text }` for the active session.
- Produces:
  - `ComposeOptions.recentTurns?: { role: 'user' | 'assistant'; text: string }[]`
  - `buildRecentTurnsBlock(turns: { role: string; text: string }[], budgetTokens = 220): string` — walks turns from newest to oldest, accumulating `- role: text` lines while the estimate fits, then reverses to chronological order and prefixes `So far in this session (most recent last):`. Returns `''` for empty input. This helper never uses head-clipping `clipToTokens` on the assembled block.
  - `composeBrief` rebrief behavior: when `recentTurns` is provided and non-empty, the `recall` part becomes the recent-turns block (ended-session recall is skipped for rebrief); normal start behavior is unchanged. No SECTION_BUDGET change in this task.

- [ ] **Step 1: Write failing tests**

In `brief.test.ts` add `describe('recent turns block', ...)`:
- empty input → `''`;
- newest turn survives a tiny budget that excludes the oldest turns;
- output order is chronological;
- block estimate ≤ budget for a long fixture.

- [ ] **Step 2: Run RED**

Run: `npx vitest run server/memory/brief.test.ts`
Expected: FAIL — `buildRecentTurnsBlock` not exported.

- [ ] **Step 3: Implement the helper and `composeBrief` branch**

- [ ] **Step 4: Wire `rebrief`**

In `server/session/service.ts` `rebrief()`, before composing: load the last 12 turns of the session ordered by `turns.id desc`, reverse to ascending, map to `{ role, text }`, and pass as `recentTurns`. Keep topic/coach behavior and the sessions.brief update unchanged.

- [ ] **Step 5: Verify**

Run: `npx vitest run server/memory/brief.test.ts && npm run verify:brief && npx tsc --noEmit`
Expected: new tests PASS; verify-brief PASS except the pre-existing local profile-content assertion if the dev DB profile lacks the expected phrase — record actual output.

- [ ] **Step 6: Commit**

```bash
git add server/memory/brief.ts server/memory/brief.test.ts server/session/service.ts
git commit -m "feat: include recent session turns when rebriefing"
```

### Task 5: Reachable Live model fallback

**Files:**
- Modify: `server/live/config.ts` (pure `nextLiveModel` helper)
- Modify: `server/live/config.test.ts` (create)
- Modify: `server/session/service.ts` (`issueToken`, `startSession` resume path, `rebrief`)
- Modify: `server/app.ts` (rebrief route body parsing)
- Modify: `src/api.ts` (`rebrief` type + optional body)
- Modify: `src/live.ts` (`setupCompleteReceived` flag)
- Modify: `src/App.tsx` (`onClose` pre-setup branch, `resumeLive`, `rebrief`)
- Test: `tools/verify-live-close.ts` additions

**Interfaces:**
- Consumes: `LIVE_MODEL_FALLBACKS` (`server/live/config.ts:8-11`); `buildLiveConfig({ brief, model })` already supports `model`.
- Produces:
  - `nextLiveModel(fallbackFrom?: string): string | null` in `config.ts` — first entry of `LIVE_MODEL_FALLBACKS` after `fallbackFrom`, or the primary when `fallbackFrom` is undefined/unknown; null when exhausted.
  - `issueToken(brief: string, model: string): Promise<LiveHandle>` — always `buildLiveConfig({ brief, model })`; callers pass the resolved model so token config and returned `model` agree.
  - `rebrief(db, sessionId, opts?: { fallbackFrom?: string })` — resolves `const model = nextLiveModel(opts?.fallbackFrom)`; throws a 503-shaped error (`Object.assign(new Error('no live model available'), { status: 503 })`) when null; updates `sessions.liveModel = model`; updates `sessions.brief` from the recomposed brief as today.
  - `LiveSession.setupCompleteReceived: boolean` — reset to false in `connect()`, set true in the `setupComplete` branch.
  - Client `api.rebrief(id, fallbackFrom?)` returns `{ brief, brief_tokens, live, model }`.

- [ ] **Step 1: Write failing tests for `nextLiveModel`**

In `server/live/config.test.ts`: unknown/undefined → primary; primary → second model; last model → null.

- [ ] **Step 2: Run RED**

Run: `npx vitest run server/live/config.test.ts`
Expected: FAIL — helper missing.

- [ ] **Step 3: Implement server model resolution**

- [ ] **Step 4: Fix resume token/model mismatch**

In `startSession` resume branch, resolve `const model = active.liveModel ?? LIVE_MODEL` **before** `issueToken(active.brief, model)` and return that same model. In the fresh-session branch keep `LIVE_MODEL` for both. This closes the latent mismatch where the returned model differed from the token config.

- [ ] **Step 5: Route + client type**

`server/app.ts` rebrief route: parse optional JSON body `{ fallbackFrom?: string }` defensively (empty body allowed) and pass through. `src/api.ts`: add `model: string` to the rebrief response type and optional `fallbackFrom` param.

- [ ] **Step 6: Client pre-setup fallback**

In `App.tsx` `onClose`: before the existing auto-reconnect branch, if `!live.setupCompleteReceived && !autoRef.current.ended`, call a new `fallbackLive(live)` path: `api.rebrief(id, startedRef.current.model)`, set `startedRef.current.model = result.model`, `tracker.reset()` (Task 3), `live.reconnect(result.live.socket, result.model)`. Guard with a `fallbackAttemptedRef` holding a Set of attempted model strings for this Session mount; if `nextLiveModel` server-side returns 503, set error `AI đang quá tải ở mọi model — bấm “Kết thúc” để lưu phiên này rồi thử lại sau.` and stop. `resumeLive` and manual `rebrief` must also assign the returned `model` into `startedRef.current.model` before reconnecting (today they reuse the stale stored model).

- [ ] **Step 7: Verify**

Run: `npx vitest run server/live/config.test.ts && npx tsc --noEmit && npm run verify:live-close` (extend `tools/verify-live-close.ts` with asserts that `setupCompleteReceived` flips only after setup and resets on reconnect).
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add server/live/config.ts server/live/config.test.ts server/session/service.ts server/app.ts src/api.ts src/live.ts src/App.tsx tools/verify-live-close.ts
git commit -m "feat: fall back to the next live model when setup never completes"
```

### Task 6: Session unmount cleanup without breaking StrictMode remount

**Files:**
- Modify: `src/App.tsx` (mount effect cleanup, `connect` reuse guard)
- Modify: `src/live.ts` (add `disconnect()` already exists — verify it stops mic tracks; extend if it only closes the socket)

**Interfaces:**
- Consumes: Task 5's `LiveSession` (single instance per `Session` mount via `liveRef`).
- Produces lifecycle rule:
  - Cleanup schedules disconnect after a 300 ms grace (`disconnectTimerRef`); a remount effect clears that timer.
  - On remount, if `liveRef.current` exists and its socket is OPEN or CONNECTING (`live.connected` or a new `connecting` getter), reuse it: skip creating a new `LiveSession` and skip calling `connect()` again with the same single-use token; just re-attach handlers state (`setSeconds` from `started_at` still applies).
  - If no live instance exists, proceed with the existing start/connect flow.

- [ ] **Step 1: Check current `disconnect()`**

Read `LiveSession.disconnect()` and `stopAudio()` in `src/live.ts`. Confirm disconnect closes the socket **and** stops mic tracks/processors. If it only closes the socket, extend it to stop tracks; this is part of this task, not a separate refactor.

- [ ] **Step 2: Implement grace disconnect + reuse guard**

In the mount effect cleanup: `disconnectTimerRef.current = setTimeout(() => liveRef.current?.disconnect(), 300)`. At effect start: clear that timer if present. In `connect()` callback path from the mount effect, first check the reuse condition above and return early when reusing.

- [ ] **Step 3: Verify**

Run: `npx tsc --noEmit && npx vitest run && npm run build`
Manual check (record in ledger): dev server + StrictMode — session connects once, no duplicate session rows, no second-token connection error; switch to another tab for >1s and back — mic indicator off while away, session resumes or restarts cleanly on return.

- [ ] **Step 4: Commit**

```bash
git add src/App.tsx src/live.ts
git commit -m "fix: disconnect the live session when leaving the session view"
```

### Task 7: Extraction-authoritative mode scoring

**Files:**
- Modify: `server/db/schema.ts` (`sessions.scores`)
- Generate: `drizzle/0008_*.sql` + journal/snapshot via `npm run db:generate`
- Modify: `server/extract/schema.ts` (rubric/model_answer fields)
- Modify: `server/extract/prompt.ts` (per-mode scoring instructions + context type gains `coachMode`)
- Modify: `server/extract/run.ts` (`extractAndStore` selects `coachMode`; `applyExtraction` writes scores)
- Modify: `server/extract/providers.ts` (`maxOutputTokens` 2000 → 3000 on the Gemini path only)
- Modify: `server/session/service.ts` (`EndResult.scores?`)
- Modify: `server/session/history.ts` (`SessionDetail` select gains `scores`, `tomorrow`)
- Modify: `src/api.ts` (`EndResult`/`SessionDetail` types gain `scores`)
- Modify: `src/App.tsx` (Summary rubric + model answer display with a “Đọc” speechSynthesis button)
- Modify: `server/memory/brief.ts` (remove spoken minute-8 scoring sentences from `INTERVIEW_RULES`/`REASON_RULES`; replace with one short line that scoring happens after the session — keep each rules string ≤250 tokens)
- Test: `server/extract/schema.test.ts` additions, `server/memory/brief.test.ts` budget assertions (existing)

**Interfaces:**
- Produces `sessions.scores: jsonb('scores').$type<SessionScores>() | null` where:
```ts
export interface RubricItem { criterion: string; score: number; evidence: string }
export interface SessionScores { rubric: RubricItem[]; modelAnswer: string }
```
- Extraction schema gains flat fields with defaults so older recorded payloads still parse: `rubric: z.array(z.object({ criterion: z.string(), score: z.number().int().min(1).max(5), evidence: z.string().max(180) })).max(4).default([])` and `model_answer: z.string().max(1200).default('')`; JSON schema mirrors them as required properties like the existing fields.
- Prompt context gains `coachMode`; scoring instructions per mode: interview axes clarity/depth/numbers/honesty; reason axes structure/reasoning/evidence/conversation flow; reflex and coach → empty rubric and empty model answer instructions.
- `applyExtraction` writes `scores` only when `rubric.length > 0` (in the same sessions update as summary); the existing early-return when summary already exists stays, so pre-existing sessions keep `scores = null`.

- [ ] **Step 1: Write failing schema tests**

Add to `server/extract/schema.test.ts`: a valid extraction with rubric/model_answer parses; score 6 is rejected; missing rubric/model_answer defaults to `[]`/`''`.

- [ ] **Step 2: Run RED**

Run: `npx vitest run server/extract/schema.test.ts`
Expected: FAIL — scores rejected/missing.

- [ ] **Step 3: Schema + migration**

Add the column and types, run `npm run db:generate`, verify the generated SQL/journal/snapshot, then `npm run db:migrate` locally.

- [ ] **Step 4: Extraction schema, prompt, providers**

- [ ] **Step 5: `extractAndStore` + `applyExtraction`**

Select `sessions.coachMode` alongside existing fields and pass it into `extractTranscript` context. In `applyExtraction`, extend the sessions update with `scores` when rubric non-empty.

- [ ] **Step 6: Rules text change**

Replace the minute-8 scoring sentences in `INTERVIEW_RULES` and `REASON_RULES` with: `- Do not score me during the session; scoring happens afterwards.` Keep budgets green via existing brief tests.

- [ ] **Step 7: API + UI**

Add `scores` to `EndResult` (from `applyExtraction` result via `endSession`) and to `SessionDetail` select/response. Summary (fed by `sessionStorage.summary_data`) renders rubric rows (criterion, score/5, evidence) and the model answer with a “Đọc” button using `speechSynthesis` that speaks `modelAnswer` and cancels on unmount/toggle.

- [ ] **Step 8: Verify**

Run: `npm run db:migrate && npx vitest run && npx tsc --noEmit && npm run build && npx tsx tools/verify-api.ts && npx tsx tools/verify-extract.ts`
Expected: unit/typecheck/build PASS; verify scripts PASS except the two known dev-DB pollution assertions if still present — record actual output.

- [ ] **Step 9: Commit**

```bash
git add server/db/schema.ts server/extract server/session server/memory/brief.ts src/api.ts src/App.tsx drizzle
git commit -m "feat: store extraction-based mode scores on the session"
```

### Task 8: Full verification and rollout

**Files:**
- Modify: `README.md`, `README.vi.md` only if behavior text changed (scoring display, fallback behavior) — mirror headings/line numbers in both files

**Interfaces:**
- Consumes: Tasks 1–7.

- [ ] **Step 1: Full local suite**

Run: `npx vitest run --reporter=verbose && npx tsc --noEmit && npm run build && npx tsx tools/verify-brief.ts && npx tsx tools/verify-api.ts && npm run verify:live-close && npx tsx tools/verify-extract.ts`
Expected: all green except explicitly recorded pre-existing local-DB assertions (`profile còn phần số liệu` in verify-brief when the dev profile lacks the phrase; the two verify-extract pollution cases). Any other failure stops the rollout.

- [ ] **Step 2: Production migration + deploy (only on explicit user instruction)**

Run production migration with `npx vercel env run -e production -- npx drizzle-kit migrate` (never `vercel env pull` — pulled values are `[env:NAME]` references that drizzle cannot use), then `npx vercel --prod --yes`, then check `/api/health` and page title on `https://english-voice-coach-five.vercel.app`.

- [ ] **Step 3: Manual smoke on production**

One normal session per coach mode end-to-end (Summary shows corrections and, for interview/reason, rubric + model answer), one forced reconnect/rebrief, one tab switch away/back, one session where the primary model is simulated unavailable is **not** required in production — cover fallback via `verify-live-close` locally instead.

- [ ] **Step 4: Commit docs if changed**

```bash
git add README.md README.vi.md
git commit -m "docs: document live session fixes and mode scores"
```
