import { describe, expect, it } from 'vitest';
import {
  buildRecentTurnsBlock,
  deriveTopic,
  estimateTokens,
  INTERVIEW_RULES,
  PACE_RULE,
  REASON_RULES,
  REFLEX_RULES,
  RULES,
  reviewLineFor,
  rulesFor,
} from './brief';

const allRules = [
  ['coach', RULES],
  ['interview', INTERVIEW_RULES],
  ['reflex', REFLEX_RULES],
  ['reason', REASON_RULES],
] as const;

const reasonTopics = [
  'a technical decision I would defend with numbers',
  'a production incident from cause to fix',
  'why a migration was worth its cost',
  'a disagreement settled with evidence',
  'choosing between two competing fixes',
  'explaining a tradeoff to a non-technical manager',
];

describe('reason mode brief', () => {
  it('keeps RULES inside the 250-token budget', () => {
    expect(estimateTokens(REASON_RULES)).toBeLessThanOrEqual(250);
  });

  it('selects REASON_RULES for reason mode', () => {
    expect(rulesFor('reason')).toBe(REASON_RULES);
    expect(rulesFor('coach')).not.toBe(REASON_RULES);
  });

  it('rotates all six reason topics by session count', () => {
    for (let i = 0; i < reasonTopics.length; i++) {
      expect(deriveTopic({ dueVocab: [], topMistakes: [], sessionCount: i, coach: 'reason' }))
        .toBe(`mock reasoning on ${reasonTopics[i]}`);
    }
  });

  it('includes the pacing instruction for every coach mode', () => {
    for (const [mode, rules] of allRules) {
      expect(rulesFor(mode)).toBe(rules);
      expect(rules).toContain(PACE_RULE.trim());
    }
  });

  it('keeps every coach-mode rules inside the 250-token budget', () => {
    for (const [mode, rules] of allRules) {
      expect(estimateTokens(rules)).toBeLessThanOrEqual(250);
    }
  });

  it('includes the pacing line exactly once per rules string', () => {
    for (const [mode, rules] of allRules) {
      expect(rules.split(PACE_RULE.trim()).length - 1).toBe(1);
    }
  });
});

describe('chunk review line', () => {
  const chunks = [
    { phrase: 'take responsibility for' },
    { phrase: 'make a decision' },
  ];

  it('asks every coach mode to model and reuse due chunks', () => {
    for (const [mode] of allRules) {
      const line = reviewLineFor(mode, chunks);
      expect(line).toContain('Model each chunk');
      expect(line).toContain('reuse');
      expect(line).toContain('"take responsibility for"');
      expect(line).toContain('no spelling quiz');
    }
  });

  it('returns null when no chunk is due', () => {
    for (const [mode] of allRules) {
      expect(reviewLineFor(mode, [])).toBeNull();
    }
  });

  it('caps at two chunks and stays inside the today budget', () => {
    const line = reviewLineFor('interview', [
      { phrase: 'take responsibility for' },
      { phrase: 'make a decision' },
      { phrase: 'on the same page' },
    ]);
    expect(line).toContain('"take responsibility for"');
    expect(line).toContain('"make a decision"');
    expect(line).not.toContain('on the same page');
    expect(estimateTokens(line ?? '')).toBeLessThanOrEqual(40);
  });
});

describe('recent turns block', () => {
  it('returns empty string for no turns', () => {
    expect(buildRecentTurnsBlock([])).toBe('');
  });

  it('keeps the newest turn when the budget excludes the oldest', () => {
    const turns = [
      { role: 'user', text: 'first question about the migration timeline and the rollout plan' },
      { role: 'assistant', text: 'second answer about the database schema and the backfill job' },
      { role: 'user', text: 'latest question about rollback' },
    ];
    const block = buildRecentTurnsBlock(turns, 40);
    expect(block).toContain('latest question about rollback');
    expect(estimateTokens(block)).toBeLessThanOrEqual(40);
  });

  it('is chronological', () => {
    const block = buildRecentTurnsBlock([
      { role: 'user', text: 'one' },
      { role: 'assistant', text: 'two' },
      { role: 'user', text: 'three' },
    ]);
    expect(block.indexOf('one')).toBeLessThan(block.indexOf('two'));
    expect(block.indexOf('two')).toBeLessThan(block.indexOf('three'));
    expect(block).toContain('So far in this session');
  });

  it('fits the budget for a long fixture', () => {
    const turns = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      text: `turn ${i} ` + 'word '.repeat(30),
    }));
    const block = buildRecentTurnsBlock(turns, 220);
    expect(estimateTokens(block)).toBeLessThanOrEqual(220);
    expect(block).toContain('turn 11');
  });
});
