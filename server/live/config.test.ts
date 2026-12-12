import { describe, expect, it } from 'vitest';
import { LIVE_MODEL_FALLBACKS, nextLiveModel } from './config';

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
