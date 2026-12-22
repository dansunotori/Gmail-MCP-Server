import { describe, expect, it } from 'vitest';
import { reservedNumbers } from './roadmap-items.mjs';

describe('reservedNumbers', () => {
  it('gives the number of every highest-number comment line, and the same numbers each time it reads the same roadmap', () => {
    const roadmap = '<!-- highest item number: 7 -->\n\n# Roadmap\n\n```\n<!-- highest item number: 9 -->\n```\n';
    expect(reservedNumbers(roadmap)).toEqual([7, 9]);
    expect(reservedNumbers(roadmap)).toEqual([7, 9]);
  });
});
