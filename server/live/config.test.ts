import { describe, expect, it } from 'vitest';
import { LIVE_MODEL, LIVE_MODEL_FALLBACKS, nextLiveModel, rebriefModel } from './config';

describe('nextLiveModel', () => {
  it('returns the primary model for undefined or unknown input', () => {
    expect(nextLiveModel()).toBe(LIVE_MODEL_FALLBACKS[0]);
    expect(nextLiveModel('models/nope')).toBe(LIVE_MODEL_FALLBACKS[0]);
  });

  it('returns the next model after the given one', () => {
    const first = LIVE_MODEL_FALLBACKS[0];
    const second = LIVE_MODEL_FALLBACKS[1];
    if (first && second) expect(nextLiveModel(first)).toBe(second);
  });

  it('returns null when the given model is the last fallback', () => {
    const last = LIVE_MODEL_FALLBACKS[LIVE_MODEL_FALLBACKS.length - 1];
    if (last) expect(nextLiveModel(last)).toBeNull();
  });
});

describe('rebriefModel', () => {
  it('keeps the current model when no fallback was requested', () => {
    const fallback = LIVE_MODEL_FALLBACKS[1]!;
    expect(rebriefModel(fallback)).toBe(fallback);
    expect(rebriefModel(fallback, undefined)).toBe(fallback);
  });

  it('falls back to the primary when there is no current model', () => {
    expect(rebriefModel(null)).toBe(LIVE_MODEL);
    expect(rebriefModel(undefined)).toBe(LIVE_MODEL);
  });

  it('advances past the failed model when fallbackFrom is given', () => {
    const first = LIVE_MODEL_FALLBACKS[0]!;
    const second = LIVE_MODEL_FALLBACKS[1]!;
    expect(rebriefModel(first, first)).toBe(second);
  });
});
