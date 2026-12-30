import { describe, it, expect } from 'vitest';
import { parseQuickAnswerKey } from '../../src/features/editor/question-studio';

describe('Quick Key Answer Importer (A–F & Multi-Select)', () => {
  it('parses single and multi-select A–F pairs like 1A 2BD 3C 4AEF', () => {
    const parsed = parseQuickAnswerKey('1A 2BD 3C 4AEF');
    expect(parsed[1]).toEqual([0]);
    expect(parsed[2]).toEqual([1, 3]);
    expect(parsed[3]).toEqual([2]);
    expect(parsed[4]).toEqual([0, 4, 5]);
  });

  it('parses dotted, comma-separated, and Vietnamese formats', () => {
    const parsed = parseQuickAnswerKey('Câu 1: A, E\n2. F\n3-B,D\n4: C');
    expect(parsed[1]).toEqual([0, 4]);
    expect(parsed[2]).toEqual([5]);
    expect(parsed[3]).toEqual([1, 3]);
    expect(parsed[4]).toEqual([2]);
  });

  it('parses continuous A–F letter strings with custom start number', () => {
    const parsed = parseQuickAnswerKey('ABCEF', 10);
    expect(parsed[10]).toEqual([0]);
    expect(parsed[11]).toEqual([1]);
    expect(parsed[12]).toEqual([2]);
    expect(parsed[13]).toEqual([4]);
    expect(parsed[14]).toEqual([5]);
  });
});
