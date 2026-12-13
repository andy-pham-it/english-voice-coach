/**
 * Pure transcript-line bookkeeping for the Session view.
 *
 * A line is "closed" once the speaker has finished it (role change or
 * turnComplete). Periodic flush sends only the closed prefix, so a
 * still-growing tail bubble is never marked sent and then merged into.
 */

export interface Line {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  closed?: boolean;
  /** Only on user lines: ms from AI finishing to the learner's first sound. */
  firstWordMs?: number;
}

/** Append a chunk: merge into an open same-role tail, else close-and-append. */
export function appendLine(lines: Line[], line: Line): Line[] {
  const last = lines[lines.length - 1];
  if (last && last.role === line.role && !last.closed) {
    const merged = [...lines];
    merged[merged.length - 1] = { ...last, text: last.text + line.text };
    return merged;
  }
  if (last && !last.closed) {
    return [...lines.slice(0, -1), { ...last, closed: true }, line];
  }
  return [...lines, line];
}

/** Mark the last line closed without mutating the input objects. */
export function closeLastLine(lines: Line[]): Line[] {
  if (lines.length === 0) return lines;
  const last = lines[lines.length - 1]!;
  if (last.closed) return lines;
  return [...lines.slice(0, -1), { ...last, closed: true }];
}

/** Lines safe to send now: the closed prefix, or everything when final. */
export function selectFlushable(lines: Line[], opts: { final: boolean }): Line[] {
  if (opts.final) return [...lines];
  const out: Line[] = [];
  for (const l of lines) {
    if (!l.closed) break;
    out.push(l);
  }
  return out;
}

/**
 * Server idempotency key for one flushed line. Line ids restart at 1 on
 * every Session mount, so session+line alone collide after a real remount
 * (tab switch, page reload): the mount token makes keys unique per mount
 * while staying stable for retries within the same mount.
 */
export function turnKey(sessionId: number, mountToken: string, lineId: number): string {
  return `${sessionId}:${mountToken}:${lineId}`;
}

/** A pending first-word latency is usable only within 60s of being measured. */
export function takePendingFirstWord(
  pending: { ms: number; at: number } | null,
  now: number,
): number | null {
  if (!pending) return null;
  if (now - pending.at > 60_000) return null;
  return pending.ms;
}
