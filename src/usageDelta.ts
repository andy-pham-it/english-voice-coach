import type { LiveUsage } from './live';

export interface UsageDelta {
  audioSec: number;
  tokens: number;
}

export interface UsageTracker {
  readonly generation: number;
  onUsage(u: LiveUsage, audioSec: number, gen?: number): void;
  reset(): void;
  takeDelta(): UsageDelta;
  commitDelta(d: UsageDelta): void;
}

/**
 * Live API báo usage dạng cumulative theo từng kết nối, còn server cộng dồn
 * theo delta. Tracker giữ hai baseline đã commit — chỉ tiến sau khi request
 * events thành công — nên một lần gửi hỏng sẽ gửi lại đúng delta cũ.
 * `reset()` khi nối socket mới: tổng token cumulative về 0 ở socket mới,
 * baseline đã commit giữ nguyên, delta bị clamp về 0 thay vì âm.
 * Audio seconds do LiveSession cộng dồn xuyên suốt phiên nên không reset.
 */
export function createUsageTracker(): UsageTracker {
  let generation = 0;
  let observedTokens = 0;
  let observedAudioSec = 0;
  let committedTokens = 0;
  let committedAudioSec = 0;

  return {
    get generation() {
      return generation;
    },
    onUsage(u, audioSec, gen) {
      if (gen !== undefined && gen !== generation) return;
      if (u.totalTokens !== undefined) observedTokens = Math.max(observedTokens, u.totalTokens);
      observedAudioSec = Math.max(observedAudioSec, audioSec);
    },
    reset() {
      generation += 1;
      observedTokens = 0;
    },
    takeDelta() {
      return {
        tokens: Math.max(0, observedTokens - committedTokens),
        audioSec: Math.max(0, observedAudioSec - committedAudioSec),
      };
    },
    commitDelta(d) {
      committedTokens += d.tokens;
      committedAudioSec += d.audioSec;
    },
  };
}
