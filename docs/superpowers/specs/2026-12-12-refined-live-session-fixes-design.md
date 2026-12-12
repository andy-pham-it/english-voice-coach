# Refined Design: Live Session Integrity, Rebrief Context, Model Fallback, and Mode Scoring

Status: Draft — awaiting human approval

## Intent

This spec refines an external review proposal for the Live session lifecycle. The
review identified real defects, but several proposed mechanisms were incomplete
or would create a second, conflicting source of truth. This refined design keeps
the useful findings, corrects the flawed assumptions, and splits the work into
small, independently testable batches.

The goals are to:

1. Stop losing or duplicating transcript turns during periodic flushes,
   reconnects, and session ending.
2. Make extraction read turns in the same order as session history.
3. Make Home/Context due-vocab ordering consistent with the brief.
4. Report live usage deltas from the client; the server already supports them.
5. Give rebrief/reconnect the most recent turns from the current session without
   clipping away the newest context.
6. Make the already-declared Live model fallback actually reachable.
7. Prevent microphone/WebSocket leaks when the Session view unmounts.
8. Decide whether live minute-8 feedback or post-session extraction is the
   authoritative score before implementing either scoring surface.

## Non-goals

- Changing the four coach modes or their existing rules text, except where a
  batch explicitly needs a new cue or score rubric.
- Rewriting the Live client, session service, or extraction pipeline.
- Adding a generic settings page, model picker, or per-user configuration.
- Backfilling scores for sessions extracted before the scores feature exists.
- Treating a spoken live score and an extraction score as two independent
  truths.
- Reusing `tomorrow[]` sentences as reflex model answers. Tomorrow sentences
  become vocabulary rows and would pollute chunk review and Drill with full
  sentences.

## Confirmed defects and corrected assumptions

### Flush can lose the tail of a long turn

`Session.flush()` sends `lines[sentRef:]`, including the final line while it is
still growing. On success it advances `sentRef` to the current length. Later
chunks merge into that already-sent element, so the remainder may never be sent.

The failure path is also unsafe: restoring `sentRef` by subtracting the old
pending length can rewind across lines sent by another flush. The server has no
idempotency key for events, so a request that succeeds server-side but times out
client-side can duplicate turns on retry.

`end()` must not silently proceed as if a failed final flush succeeded.

### Extraction order disagrees with history order

History orders turns by `id` and documents why: `id` is insertion order, while
client-provided `createdAt` values can tie or be skewed. Extraction currently
orders by `createdAt`. This is a small, definite fix.

### Due-vocab ordering is inconsistent, but the helper cannot simply replace every query

The brief uses `dueVocabQuery`, ordered by `nextReview asc nulls last`, then
`count desc`. Home/Context queries order by `count desc` only. The inconsistency
is real.

However, `dueVocabQuery` selects only `phrase`. `getContext` also needs `id`,
`count`, and `nextReview`. The corrected fix is either to correct the ordering
in the existing queries or extend a shared query without changing each caller's
returned fields unexpectedly.

### Usage reporting is missing on the client only

The browser currently drops Live `usageMetadata`. The server path is already
complete: the events schema accepts optional usage, the client API type already
allows it, and `appendEvents` accumulates audio seconds and tokens into
`usageDaily`.

The client must send deltas, not cumulative totals, and must reset cumulative
token tracking on reconnect. Late usage events from a dying socket must not
overwrite the new connection's baseline.

### Rebrief lacks current-session context

Rebrief recomposes a brief from topic/coach mode and recalled ended sessions.
It does not include turns from the current, still-active session. After a
reconnect, the model can lose the immediate conversational context.

The proposed fix must preserve the newest turns. The existing token clipping
keeps the head and cuts the tail, so a chronological recent-turn block clipped
by the normal helper would lose exactly the turns it is meant to preserve.

### Live model fallbacks are declared but unreachable

`LIVE_MODEL_FALLBACKS` exists, but token issuance always configures the primary
model. The fallback token-mint loop alone is insufficient because creating an
auth token may succeed even when the model is unavailable; failure can surface
when the WebSocket setup is attempted.

The reliable fallback signal is therefore a client socket that closes before
`setupComplete`. The client must track that state, request a fresh token for the
next model, update its stored model, and reconnect once per failed model.

The rebrief response already contains `model` server-side, but the client type
omits it and reconnect paths use stale `startedRef.model`.

### Tab-switch leak is real; the StrictMode explanation needs correction

Switching views unmounts `Session`. Current cleanup clears timers but does not
disconnect the Live socket or stop microphone capture. A remounted Session can
create another connection while the old one remains alive.

A naive disconnect in cleanup is not enough under React StrictMode with
single-use tokens: if cleanup disconnects after connect, the second mount may
try to reuse an already-consumed token. The implementation needs a deferred or
ownership-aware disconnect pattern, not merely “disconnect if a socket exists.”

### Minute-8 scoring currently has no reliable mechanism

Interview and reason rules ask for scoring after eight minutes, but no client
clock sends that cue. Sending text through `realtimeInput.text` is supported by
the Gemini Live API.

The external proposal creates a second problem: a spoken live score is
transcribed into assistant turns and extraction would independently score the
same session. The learner could hear one score and later see another. Before
implementation, the product must choose one authoritative scoring source.

## Batch 1: Transcript integrity and ordering

Implement first. No database migration and no model/provider change.

### 1.1 Flush ownership and cursor invariants

Refactor `Session` flush behavior so these invariants hold:

- Only one flush is in flight.
- The cursor is advanced synchronously for exactly the snapshot being sent.
- A line that may still grow is not marked sent merely because its current
  prefix was flushed.
- On failure, restore only the unsent snapshot; never rewind across lines sent
  by a later flush.
- The flush lock is released in all success and failure paths.
- `end()`, rebrief, and resume use the same flush path rather than racing the
  periodic timer.

The cleanest implementation is to close the current turn on turn completion or
final transcription before treating it as flushable. If interim text must be
flushed for safety, the client needs stable line identity and server-side
reconciliation; simply slicing by array index is not sufficient.

### 1.2 End-of-session failure behavior

If the final flush fails, `end()` must not report a clean finish as though all
turns were stored. It should either:

- retry the flush once and then end, or
- surface the failure and keep the user on a recoverable path, or
- explicitly end with a partial-transcript warning.

The chosen behavior must be reflected in UI copy and tests.

### 1.3 Server event idempotency

Add a de-duplication mechanism for retried event batches, or constrain client
retries so a timeout-after-insert cannot append the same turns twice. The
mechanism must be scoped to the session and must not break the existing
append-only turn model.

Do not ship the client lock alone and claim duplicate safety.

### 1.4 Extraction ordering

Change `extractAndStore` to order turns by `id`, matching session history.

### 1.5 Due-vocab ordering

Make Home/Context ordering match brief ordering:

- due items first by `nextReview asc nulls last`;
- then `count desc`.

Preserve existing limits and response fields. Prefer correcting the existing
queries or extending a shared query shape explicitly; do not replace
`getContext` with a phrase-only helper and lose fields.

### Tests for Batch 1

- A long merged turn is flushed periodically and still retains its final tail.
- Concurrent periodic flush and `end()` cannot lose or duplicate lines.
- Failed flush restores only its own snapshot.
- Retry after a simulated server-side success does not duplicate turns.
- Extraction reads turns in `id` order.
- Home/Context due ordering matches brief ordering.
- Existing API, brief, typecheck, and build checks remain green.

## Batch 2: Client usage deltas

Implement after Batch 1. No server schema change is expected.

### Design

- Keep the latest cumulative `totalTokenCount` for the active socket.
- Keep `lastSentTokens` and `lastSentAudioSec`.
- On each flush, send only positive deltas.
- Advance sent baselines only after a successful events request.
- Reset cumulative token baseline when a new socket connects.
- Stamp usage callbacks with a socket generation so events from an old socket
  cannot overwrite the new baseline after reconnect.
- Include the final usage delta in the final flush before `api.end`.

### Tests for Batch 2

- Delta math for audio seconds and tokens.
- No negative delta after reconnect.
- Failed flush does not advance baselines.
- Successful retry sends the same delta once.
- Late usage from an old socket generation is ignored.
- `verify-api` usage-daily assertions remain green.

## Batch 3: Current-session context on rebrief

Implement after the flush invariants are stable.

### Design

Add a pure helper that builds the recent-turns block before it is passed into
brief composition. The helper must:

- accept turns in chronological order;
- select the most recent turns that fit the budget;
- preserve chronological readability for the model;
- drop older turns first when clipping is required;
- return an empty string when there are no turns.

`composeBrief` may accept `recentTurns`, but token budgeting must be explicit.
Do not silently clip the state section to a smaller number and assume the week
statistics line is the part removed. If state needs a smaller rebrief variant,
change its rendered content deliberately.

A rebrief budget variant is acceptable only if `joinBrief` receives those
budgets explicitly and tests cover both normal and rebrief composition.

### Tests for Batch 3

- Newest turns survive clipping.
- Older turns are dropped before newer turns.
- Empty recent-turn input produces no current-session section.
- Normal brief composition is unchanged.
- Rebrief brief remains within the total budget.
- Topic, coach rules, due chunks, and opener still appear.

## Batch 4: Reachable Live model fallback

Implement after rebrief can compose a fresh token/config safely.

### Server

- `issueToken` may try configured models when token creation itself fails.
- `buildLiveConfig` must receive the selected model explicitly.
- Resume and rebrief must return a model consistent with the token that was
  configured. A stored `liveModel` must never be returned with a token configured
  for a different model.
- `POST /api/session/:id/rebrief` accepts optional `fallbackFrom`.
- The server skips models already attempted for that session and selects the
  next configured fallback.
- If no fallback remains, return a predictable error the client can display.

### Client

- Track whether `setupComplete` was received for the current socket.
- On close before setup, and only before any successful setup, request fallback
  through rebrief once for that model.
- Update `startedRef.model` from the rebrief response before reconnecting.
- Add `model` to the client rebrief response type.
- Do not loop forever: track attempted models for the session.
- If the fallback also closes before setup, stop and show a recoverable error
  instead of repeatedly reconnecting.
- Auto-reconnect for an established session remains distinct from pre-setup
  model fallback.

### Tests for Batch 4

- Token creation failure advances to the next model where applicable.
- Close before `setupComplete` triggers exactly one fallback attempt to the next
  model.
- Close after `setupComplete` does not trigger model fallback.
- Fallback model is persisted/returned consistently.
- Exhausting all models stops with a clear error.
- Normal primary-model connection is unchanged.

## Batch 5: Session unmount cleanup

Implement separately from fallback because it touches React lifecycle and
single-use token behavior.

### Design requirements

- Leaving the Session view must stop microphone capture and close the socket.
- Remounting must be able to resume or start a session without a leaked old
  connection.
- StrictMode double-mount must not reuse a consumed token after cleanup has
  disconnected a connected socket.
- The implementation must distinguish “cleanup before connect” from “cleanup
  after connect.”
- If the user abandons a session by switching tabs, the server-side session may
  remain active until the existing resume window expires; the client must not
  leave hardware resources running.

### Tests for Batch 5

- Unmount after connect closes socket and stops mic.
- Unmount before connect does not consume or invalidate the pending session
  start incorrectly.
- StrictMode-style mount/unmount/remount produces one usable connection.
- Returning to Session does not create a duplicate active connection.

## Decision gate: live cue versus extraction scoring

Do not implement minute-8 live scoring and post-session extraction scoring as
independent authorities.

### Recommended direction

Use **post-session extraction as the authoritative score**. It can be stored,
shown in Summary/History, and rechecked against the transcript. A live cue, if
retained, should be framed only as immediate spoken feedback and must not be
presented as the stored result.

### If live cue is retained

- Send it only on turn completion, not while the learner is speaking.
- Do not use a hard cap that interrupts a monologue.
- Mark or exclude the cue and immediate scoring response from extraction input,
  or explicitly accept that extraction sees the feedback ritual.
- Ensure resume does not repeat the cue when eight minutes have already passed.
- Add a pure timing helper so the rule can be unit-tested outside React.

### If extraction scoring is implemented

Add a new migration through drizzle-kit so the SQL, journal, and snapshot are
consistent. Hand-writing only a SQL file is not sufficient for this project's
migration runner.

Add `sessions.scores` as nullable JSONB:

```json
{
  "rubric": [
    { "criterion": "clarity", "score": 4, "evidence": "short quoted evidence" }
  ],
  "modelAnswer": "..."
}
```

Requirements:

- `extractAndStore` selects `coachMode` and passes it into prompt context.
- Prompt context type is explicit rather than an informal bag of fields.
- Interview axes remain clarity, depth, numbers, and honesty.
- Reason axes remain structure, reasoning, evidence, and conversation flow.
- Reflex does **not** reuse `tomorrow[]` for model answers. If reflex needs
  stored model answers, give them their own schema field.
- Coach mode stores no rubric unless a later product decision adds one.
- Raise Gemini extraction `maxOutputTokens` from 2000 to 3000 if needed for the
  added fields; keep Groq strict JSON behavior intact.
- `applyExtraction` writes scores only when extraction succeeds and rubric data
  is present.
- Sessions extracted before this feature may keep `scores = null`; do not claim
  backfill unless a separate re-extraction path is designed.
- API types and Summary/History surfaces must include scores only after the DB
  field exists.

## Additional defects to track

These were found during verification but are not hidden inside the batches
above:

- Interrupted assistant speech: the current interruption handler is effectively
  a no-op, so unheard suffix text can remain in the transcript. Decide whether
  to trim it, mark it interrupted, or leave it as generated text.
- `startSession` inserts the session before token issuance. Token failure can
  leave an active orphan; the resume window mitigates this, but the lifecycle
  should be explicit.
- Latency tracking should expire stale onsets. A pending first-word timestamp
  without a transcript must not attach to the next unrelated user turn.

## Verification strategy

Each batch must land with its own tests before the next batch starts.

- Unit tests for pure helpers: flush cursor/delta logic, recent-turn clipping,
  due ordering, fallback attempt selection, and any timing helper.
- Existing brief tests for budget behavior in every coach mode.
- `tools/verify-api.ts` after session-service changes.
- `tools/verify-brief.ts` after brief changes.
- `tools/verify-live-close.ts` after Live close/setup changes.
- Typecheck and production build for every batch.
- Manual production smoke test for: one normal session, one reconnect/rebrief,
  one tab switch away and back, and one session end from each coach mode before
  declaring the scoring work done.

## Rollout order

1. Batch 1 — transcript integrity and ordering.
2. Batch 2 — usage deltas.
3. Batch 3 — current-session rebrief context.
4. Batch 4 — reachable model fallback.
5. Batch 5 — unmount cleanup.
6. Decision gate for scoring.
7. Scoring implementation only after the authoritative source is chosen.

## Approval needed

Before writing the implementation plan, confirm:

- Flush failure at session end should retry, block with a recoverable error, or
  end with an explicit partial-transcript warning.
- Extraction should be the sole authoritative score, with any live cue treated
  as non-authoritative immediate feedback.
- Reflex stored model answers, if wanted, deserve a dedicated field rather than
  reuse of `tomorrow[]`.
