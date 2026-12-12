import { describe, expect, it } from 'vitest';
import { createUsageTracker } from './usageDelta';

describe('usage tracker', () => {
  it('first delta equals the observed cumulative values', () => {
    const t = createUsageTracker();
    t.onUsage({ totalTokens: 100 }, 5);
    expect(t.takeDelta()).toEqual({ audioSec: 5, tokens: 100 });
  });

  it('after commit, the same cumulative values yield a zero delta', () => {
    const t = createUsageTracker();
    t.onUsage({ totalTokens: 100 }, 5);
    t.commitDelta(t.takeDelta());
    expect(t.takeDelta()).toEqual({ audioSec: 0, tokens: 0 });
  });

  it('without commit, takeDelta replays the same delta (failed send)', () => {
    const t = createUsageTracker();
    t.onUsage({ totalTokens: 100 }, 5);
    const first = t.takeDelta();
    expect(t.takeDelta()).toEqual(first);
  });

  it('after reset, a lower cumulative total yields 0 tokens, not negative', () => {
    const t = createUsageTracker();
    t.onUsage({ totalTokens: 100 }, 5);
    t.commitDelta(t.takeDelta());
    t.reset();
    t.onUsage({ totalTokens: 30 }, 5);
    expect(t.takeDelta().tokens).toBe(0);
  });

  it('ignores usage stamped with a stale generation', () => {
    const t = createUsageTracker();
    const gen0 = t.generation;
    t.onUsage({ totalTokens: 50 }, 2, gen0);
    t.commitDelta(t.takeDelta());
    t.reset();
    t.onUsage({ totalTokens: 999 }, 99, gen0);
    expect(t.takeDelta()).toEqual({ audioSec: 0, tokens: 0 });
    t.onUsage({ totalTokens: 120 }, 3);
    expect(t.takeDelta()).toEqual({ audioSec: 1, tokens: 70 });
  });
});
