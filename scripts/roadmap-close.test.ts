import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closeItem, main } from './roadmap-close.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Three items, the second holding a code block with a heading-like line that is not a heading.
const roadmap = [
  '# Roadmap', '', 'Work to implement, in order.', '',
  '## 1. First', '', 'One.', '',
  '## 2. Second', '', 'Two.', '', '```', '## 9. not a heading', '```', '',
  '## 3. Third', '', 'Three.', '',
].join('\n');

const lines = (...parts: string[]) => `${parts.join('\n')}\n`;

describe('closeItem', () => {
  it('removes the first item, keeps the numbers of the rest, the preamble and the spacing, and records the closed number before the first item', () => {
    expect(closeItem(roadmap, 1)).toEqual({
      markdown: lines('# Roadmap', '', 'Work to implement, in order.', '', '<!-- highest item number: 1 -->', '', '## 2. Second', '', 'Two.', '', '```', '## 9. not a heading', '```', '', '## 3. Third', '', 'Three.'),
    });
  });

  it('closes an item by its number when the numbers are out of order or have gaps, leaving a higher recorded number as it is', () => {
    const closed = closeItem('# Roadmap\n\n<!-- highest item number: 9 -->\n\n## 7. Fix\n\nFix.\n\n## 2. Second\n\nTwo.\n\n## 5. Fifth\n\nFive.\n', 2);
    expect(closed).toEqual({ markdown: '# Roadmap\n\n<!-- highest item number: 9 -->\n\n## 7. Fix\n\nFix.\n\n## 5. Fifth\n\nFive.\n' });
  });

  it('raises a lower recorded number to the closed one', () => {
    const closed = closeItem('# Roadmap\n\n<!-- highest item number: 2 -->\n\n## 1. First\n\nOne.\n\n## 4. Fourth\n\nFour.\n', 4);
    expect(closed).toEqual({ markdown: '# Roadmap\n\n<!-- highest item number: 4 -->\n\n## 1. First\n\nOne.\n' });
  });

  it('closing the last item leaves the file ending in one newline', () => {
    expect(closeItem(roadmap, 3)).toEqual({
      markdown: lines('# Roadmap', '', 'Work to implement, in order.', '', '<!-- highest item number: 3 -->', '', '## 1. First', '', 'One.', '', '## 2. Second', '', 'Two.', '', '```', '## 9. not a heading', '```'),
    });
  });

  it('closing the only item keeps the record and CRLF line endings', () => {
    expect(closeItem('# Roadmap\r\n\r\n## 1. Only\r\n\r\nIt.\r\n', 1)).toEqual({ markdown: '# Roadmap\r\n\r\n<!-- highest item number: 1 -->\r\n' });
  });

  it('closes an item of a roadmap that opens with a byte-order mark, keeping the mark', () => {
    expect(closeItem('﻿## 1. First\n\nOne.\n\n## 2. Second\n\nTwo.\n', 2)).toEqual({ markdown: '﻿<!-- highest item number: 2 -->\n\n## 1. First\n\nOne.\n' });
  });

  it('raises the recorded number on the first line of a roadmap that opens with a byte-order mark, keeping the mark', () => {
    expect(closeItem('﻿<!-- highest item number: 2 -->\n\n## 1. First\n\nOne.\n\n## 4. Fourth\n\nFour.\n', 4)).toEqual({ markdown: '﻿<!-- highest item number: 4 -->\n\n## 1. First\n\nOne.\n' });
  });

  it('raises the recorded number of a roadmap with CRLF line endings in place', () => {
    expect(closeItem('# Roadmap\r\n\r\n<!-- highest item number: 2 -->\r\n\r\n## 1. First\r\n\r\nOne.\r\n\r\n## 4. Fourth\r\n\r\nFour.\r\n', 4))
      .toEqual({ markdown: '# Roadmap\r\n\r\n<!-- highest item number: 4 -->\r\n\r\n## 1. First\r\n\r\nOne.\r\n' });
  });

  it('reads the recorded number from the comment line of its own, not from one a Unicode line separator sets in prose', () => {
    const preamble = 'Note <!-- highest item number: 1 -->\n\n<!-- highest item number: 64 -->\n\n';
    expect(closeItem(`${preamble}## 60. Sixty\n\nSix.\n\n## 61. Next\n\nOne.\n`, 60))
      .toEqual({ markdown: `${preamble}## 61. Next\n\nOne.\n` });
  });

  it('refuses an item that does not exist, naming the headings found', () => {
    const refused = closeItem(roadmap, 4);
    expect(refused.markdown).toBeUndefined();
    expect(refused.error).toContain('## 1. First');
    expect(refused.error).toContain('## 2. Second');
    expect(refused.error).toContain('## 3. Third');
  });

  it('refuses when the roadmap has no items', () => {
    const refused = closeItem('# Roadmap\n\nNothing open.\n', 1);
    expect(refused.markdown).toBeUndefined();
    expect(refused.error).toBeDefined();
  });

  it.each([
    ['a repeated number', '## 1. First\n\n## 1. Again\n', ['## 1. First', '## 1. Again']],
    ['a heading with no number', '## 1. First\n\n## Notes\n', ['## Notes']],
  ])('refuses headings that do not each hold a unique number: %s', (_name, input, named) => {
    const refused = closeItem(input, 1);
    expect(refused.markdown).toBeUndefined();
    expect(refused.error).toBeDefined();
    for (const heading of named) expect(refused.error).toContain(heading);
  });
});

describe('roadmap-close.mjs', () => {
  // The command line on a ROADMAP.md held in memory: its exit code, the file it leaves, its log.
  const run = (args: string[]) => {
    let file = roadmap;
    const logged: string[] = [];
    const code = main(args, { read: () => file, write: (markdown: string) => { file = markdown; }, log: (line: string) => logged.push(line) });
    return { code, file, logged };
  };

  it('closes the item in ROADMAP.md', () => {
    expect(run(['2'])).toEqual({
      code: 0,
      file: lines('# Roadmap', '', 'Work to implement, in order.', '', '<!-- highest item number: 2 -->', '', '## 1. First', '', 'One.', '', '## 3. Third', '', 'Three.'),
      logged: [],
    });
  });

  it('refuses a missing item without changing the file', () => {
    const refused = run(['4']);
    expect(refused.code).toBe(1);
    expect(refused.logged).toEqual([expect.stringMatching(/^roadmap:close: there is no item 4; /)]);
    expect(refused.file).toBe(roadmap);
  });

  it.each([[[]], [['0']], [['two']], [['1', '2']]])('refuses the arguments %j with the usage and leaves the file unchanged', (args) => {
    expect(run(args)).toEqual({ code: 2, file: roadmap, logged: ['usage: npm run roadmap:close -- <n>'] });
  });

  it('is the roadmap:close npm script', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(packageJson.scripts['roadmap:close']).toBe('node scripts/roadmap-close.mjs');
  });
});
