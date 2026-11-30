import { describe, expect, it } from 'vitest';
import { readBatch } from './script-support.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

describe('readBatch', () => {
  it('reads a found blob by its size, multi-byte text included', () => {
    // 'Привет\n' is 13 bytes in UTF-8.
    const output = Buffer.from(`${SHA_A} blob 13\nПривет\n\n`, 'utf8');
    expect(readBatch(output)).toEqual([{ type: 'blob', content: Buffer.from('Привет\n', 'utf8') }]);
  });

  it('reads an object git cannot find as missing, by the name it was asked for', () => {
    expect(readBatch(Buffer.from('HEAD:ROADMAP.md missing\n'))).toEqual([{ missing: 'HEAD:ROADMAP.md' }]);
  });

  it('reads two objects of one output apart, a line break inside the first included', () => {
    const output = Buffer.from(`${SHA_A} blob 4\na\nb\n\n${SHA_B} blob 2\ncd\n`, 'utf8');
    expect(readBatch(output)).toEqual([
      { type: 'blob', content: Buffer.from('a\nb\n') },
      { type: 'blob', content: Buffer.from('cd') },
    ]);
  });
});
