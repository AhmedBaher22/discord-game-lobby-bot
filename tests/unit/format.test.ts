import { describe, expect, it } from 'vitest';
import { fitLines, MESSAGE_LIMIT } from '../../src/discord/format.js';

describe('fitLines', () => {
  it('joins lines that fit', () => {
    expect(fitLines(['a', 'b'])).toBe('a\nb');
    expect(fitLines([])).toBe('');
  });

  it('cuts at a whole line and says how many were left out', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(40)}`);
    const result = fitLines(lines);
    expect(result.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    const output = result.split('\n');
    const note = /^\.\.\.and (\d+) more$/.exec(output.at(-1) ?? '');
    expect(note).not.toBeNull();
    expect(output.length - 1 + Number(note?.[1])).toBe(200);
    expect(output[0]).toBe(lines[0]);
  });

  it('keeps a final line that exactly fits', () => {
    const lines = ['a'.repeat(5), 'b'.repeat(13)];
    expect(fitLines(lines, 20)).toBe(lines.join('\n'));
  });

  it('stays within a small limit', () => {
    expect(fitLines(['a'.repeat(30), 'b'.repeat(30)], 40).length).toBeLessThanOrEqual(40);
  });
});
