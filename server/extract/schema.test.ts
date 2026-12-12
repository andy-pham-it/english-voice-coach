import { describe, expect, it } from 'vitest';
import { extractionSchema } from './schema';

const base = {
  topic: 'Work conversation',
  summary: 'The learner described a recent migration using clear past tense.',
  corrections: [],
  tomorrow: [],
  used_phrases: [],
  fixed_patterns: [],
};

describe('extractionSchema new_phrases', () => {
  it('accepts a chunk with an English phrase and a Vietnamese gloss', () => {
    const parsed = extractionSchema.parse({
      ...base,
      new_phrases: [{ en: 'take responsibility for', vi: 'chịu trách nhiệm về' }],
    });

    expect(parsed.new_phrases).toEqual([{ en: 'take responsibility for', vi: 'chịu trách nhiệm về' }]);
  });

  it('rejects the old bare-string chunk format', () => {
    expect(() => extractionSchema.parse({ ...base, new_phrases: ['old phrase'] })).toThrow();
  });
});

describe('extractionSchema mode scores', () => {
  const rubric = [
    { criterion: 'clarity', score: 4, evidence: 'Gave a clear structure.' },
    { criterion: 'depth', score: 3, evidence: 'Shallow on trade-offs.' },
  ];

  it('accepts a rubric and a model answer', () => {
    const parsed = extractionSchema.parse({ ...base, rubric, model_answer: 'I led the migration because…' });
    expect(parsed.rubric).toEqual(rubric);
    expect(parsed.model_answer).toContain('migration');
  });

  it('rejects a score above 5', () => {
    expect(() =>
      extractionSchema.parse({
        ...base,
        rubric: [{ criterion: 'clarity', score: 6, evidence: 'Too high.' }],
      }),
    ).toThrow();
  });

  it('defaults rubric and model_answer when absent', () => {
    const parsed = extractionSchema.parse({ ...base });
    expect(parsed.rubric).toEqual([]);
    expect(parsed.model_answer).toBe('');
  });
});
