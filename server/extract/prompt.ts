// Prompt cho một call text LLM duy nhất ở cuối phiên. Xem spec §10.6.
// Không chấm phát âm, không bịa lỗi, không dạy lại cả bài — chỉ trích xuất.

import { MAX_CORRECTIONS, MAX_NEW_PHRASES } from './schema.js';

export const EXTRACT_SYSTEM = [
  'You analyse an English-speaking practice transcript between a Vietnamese backend engineer (B1-B2) and an AI tutor.',
  'Your job is extraction, not teaching. Be conservative: a miss you are not sure about is worse than a missed one.',
  '',
  'Rules:',
  '1. Only report an error if it changes meaning or would sound clearly wrong to a native colleague.',
  '2. Skip slips of the tongue that the learner immediately corrected.',
  '3. `wrong` must be copied verbatim from a LEARNER line. Never invent or paraphrase it.',
  '4. `right` is the corrected version of that same sentence, natural spoken English.',
  '5. `pattern` must be one of the allowed enum values. If nothing fits, use vocabulary_choice.',
  '6. `note` explains the rule in Vietnamese, at most 12 words.',
  `7. Return at most ${MAX_CORRECTIONS} corrections, most impactful first. Do not pad the list.`,
  '8. Never comment on pronunciation, accent, speed or confidence.',
  `9. \`new_phrases\`: at most ${MAX_NEW_PHRASES} chunks the LEARNER used correctly and should reuse. Each has \`en\` (the phrase) and \`vi\` (a short Vietnamese gloss). Not phrases the AI said.`,
  '10. `topic` and `summary` are in English; `summary` is 2-3 sentences about what was discussed, not about errors.',
  '11. If the learner made no clear error, return an empty corrections array. That is a valid answer.',
  '12. `tomorrow`: up to 3 complete English sentences the learner can say at work tomorrow, each rewritten from a real mistake in the transcript — not grammar explanations, not new topics.',
  '13. `tomorrow[].vi` is a Vietnamese gloss, at most 15 words. `tag` is where the sentence is used.',
  '14. `used_phrases`: only phrases from the DUE list in the prompt that the learner actually used correctly. Empty array if none.',
  '15. `fixed_patterns`: only values from the "Mistakes this learner repeats often" list that the learner got right at least once in this transcript. Must be enum values, not the wrong text. Empty array if none was fixed.',
  '16. Reply with a single JSON object only, matching the given shape. No prose, no markdown code fences.',
].join('\n');

export interface TranscriptTurn {
  role: 'user' | 'assistant';
  text: string;
}

export function renderTranscript(turns: TranscriptTurn[]): string {
  return turns
    .filter((t) => t.text.trim())
    .map((t) => `${t.role === 'user' ? 'LEARNER' : 'TUTOR'}: ${t.text.trim()}`)
    .join('\n');
}

export function buildExtractPrompt(
  turns: TranscriptTurn[],
  context: {
    topicHint?: string | null;
    durationSec?: number | null;
    topMistakes?: string[];
    duePhrases?: string[];
    coachMode?: string;
  } = {},
): string {
  const lines: string[] = [];
  if (context.coachMode === 'interview') {
    lines.push(
      'Mode scoring (interview): fill `rubric` with one item per criterion — clarity, depth, numbers, honesty — each scored 1-5 with a short evidence note from the transcript. `model_answer`: about 4 sentences answering the main interview question of this session the way the learner should have.',
    );
  } else if (context.coachMode === 'reason') {
    lines.push(
      'Mode scoring (reason): fill `rubric` with one item per criterion — structure, reasoning, evidence, conversation flow — each scored 1-5 with a short evidence note from the transcript. `model_answer`: about 4 sentences, a well-structured answer to the main reasoning question of this session.',
    );
  } else {
    lines.push('Mode scoring: this session has none — return `rubric` as [] and `model_answer` as "".');
  }
  if (context.topicHint) lines.push(`Session topic (working title): ${context.topicHint}`);
  if (context.durationSec) lines.push(`Duration: ${Math.round(context.durationSec / 60)} minutes`);
  if (context.topMistakes?.length) {
    lines.push(`Mistakes this learner repeats often, watch for them: ${context.topMistakes.join(', ')}`);
  }
  if (context.duePhrases?.length) {
    lines.push('Phrases due for review (only fill used_phrases from this list):');
    for (const phrase of context.duePhrases) lines.push(`- "${phrase}"`);
  }
  lines.push('', 'Transcript:', renderTranscript(turns));
  return lines.join('\n');
}

/**
 * Giữ phần đầu và phần cuối khi transcript quá dài. Lỗi lặp thường nằm ở đầu
 * (khi người học còn lúng túng) và ở cuối (khi đã thoải mái), nên cắt giữa.
 */
export function trimTranscript(
  turns: TranscriptTurn[],
  maxChars = 6000,
): TranscriptTurn[] {
  const total = turns.reduce((n, t) => n + t.text.length, 0);
  if (total <= maxChars) return turns;

  const headBudget = Math.floor(maxChars * 0.6);
  const tailBudget = maxChars - headBudget;
  const head: TranscriptTurn[] = [];
  const tail: TranscriptTurn[] = [];
  let h = 0;
  for (const t of turns) {
    if (h + t.text.length > headBudget) break;
    head.push(t);
    h += t.text.length;
  }
  let tl = 0;
  for (let i = turns.length - 1; i >= head.length; i--) {
    const t = turns[i]!;
    if (tl + t.text.length > tailBudget) break;
    tail.unshift(t);
    tl += t.text.length;
  }
  return [...head, { role: 'assistant', text: '[… middle of the session trimmed …]' }, ...tail];
}
