import { describe, expect, it } from 'vitest';
import {
  appendLine,
  closeLastLine,
  selectFlushable,
  takePendingFirstWord,
  turnKey,
  type Line,
} from './sessionFlush';

const line = (id: number, role: Line['role'], text: string, closed = false): Line => ({
  id,
  role,
  text,
  createdAt: '2026-12-12T00:00:00.000Z',
  closed,
});

describe('selectFlushable', () => {
  it('returns only the closed prefix unless final', () => {
    const lines = [line(1, 'user', 'hello', true), line(2, 'assistant', 'hi')];
    expect(selectFlushable(lines, { final: false }).map((l) => l.id)).toEqual([1]);
    expect(selectFlushable(lines, { final: true }).map((l) => l.id)).toEqual([1, 2]);
  });

  it('returns nothing when the first line is still open', () => {
    expect(selectFlushable([line(1, 'user', 'hel')], { final: false })).toEqual([]);
  });
});

describe('closeLastLine', () => {
  it('marks only the last line closed without mutating the original object', () => {
    const original = [line(1, 'user', 'hello'), line(2, 'assistant', 'hi')];
    const closed = closeLastLine(original);
    expect(closed[1]?.closed).toBe(true);
    expect(closed[0]?.closed).toBe(false);
    expect(original[1]?.closed).toBe(false);
    expect(closed).not.toBe(original);
  });

  it('is a no-op for an empty list', () => {
    expect(closeLastLine([])).toEqual([]);
  });
});

describe('appendLine', () => {
  it('merges into an open same-role last line', () => {
    const out = appendLine([line(1, 'user', 'hel')], line(2, 'user', 'lo'));
    expect(out).toHaveLength(1);
    expect(out[0]?.text).toBe('hello');
    expect(out[0]?.id).toBe(1);
  });

  it('closes the previous line when the role changes', () => {
    const out = appendLine([line(1, 'user', 'hello')], line(2, 'assistant', 'hi'));
    expect(out).toHaveLength(2);
    expect(out[0]?.closed).toBe(true);
    expect(out[1]?.closed).toBe(false);
  });

  it('never merges into a closed last line', () => {
    const out = appendLine([line(1, 'assistant', 'hi', true)], line(2, 'assistant', ' there'));
    expect(out).toHaveLength(2);
    expect(out[0]?.text).toBe('hi');
    expect(out[1]?.text).toBe(' there');
  });
});

describe('takePendingFirstWord', () => {
  it('returns a fresh pending value', () => {
    expect(takePendingFirstWord({ ms: 420, at: 1_000 }, 2_000)).toBe(420);
  });

  it('returns null when empty or stale', () => {
    expect(takePendingFirstWord(null, 2_000)).toBeNull();
    expect(takePendingFirstWord({ ms: 420, at: 0 }, 61_000)).toBeNull();
  });
});

describe('turnKey', () => {
  it('differs across mounts for the same line id', () => {
    expect(turnKey(7, 'mount-a', 1)).not.toBe(turnKey(7, 'mount-b', 1));
  });

  it('is stable for retries within one mount', () => {
    expect(turnKey(7, 'mount-a', 3)).toBe(turnKey(7, 'mount-a', 3));
    expect(turnKey(7, 'mount-a', 3)).toBe('7:mount-a:3');
  });
});
