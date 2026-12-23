import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sourceCheck } from './source-check-fixture.js';

// A directory of the cases' own for the fixture to write under, so that what a run leaves behind
// is read apart from the directories other test files make.
const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'source-check-fixture-')));
afterAll(() => {
  fs.rmSync(parent, { recursive: true, force: true });
});

describe('sourceCheck', () => {
  it('runs a check built inside a test on the files it is given, a directory with mode 000 closed to it, and leaves no directory behind', () => {
    // A check of the case's own: it says whether it runs under the parent, and exits 1 when it
    // cannot read the file it is given.
    const check = sourceCheck((_args, io) => {
      io.stdout(path.relative(parent, io.cwd).startsWith('..') ? 'elsewhere' : 'under the parent');
      try {
        fs.readFileSync(path.join(io.cwd, 'src/closed/inside.ts'));
        return 0;
      } catch {
        return 1;
      }
    }, 'git ls-files -z -- src', {}, parent);
    const files = { 'src/closed/inside.ts': 'export const inside = 1;\n' };
    expect(check(files)).toEqual({ code: 0, stderr: '', stdout: 'under the parent' });
    expect(check(files, { 'src/closed': 0o000 })).toEqual({ code: 1, stderr: '', stdout: 'under the parent' });
    expect(fs.readdirSync(parent)).toEqual([]);
  });
});
