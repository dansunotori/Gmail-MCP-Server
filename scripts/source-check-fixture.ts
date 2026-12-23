// What the tests of the source checks (check-html-parsing.mjs, check-markdown-parsing.mjs) share:
// a check run on files written to a directory of their own, git answering for it, and the
// assertion on where the check's findings point.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect } from 'vitest';
import { answeringRun, runMain } from './git-fixture.js';

type Main = Parameters<typeof runMain>[0];
type Files = Record<string, string | null | { link: string }>;

// A runner of the check main: called with files (path to text, null for a file the index lists
// but the working tree lacks, or { link } for a symbolic link to that path) and modes (a path's
// permissions), it writes them to a new directory with the stand-ins (the files the check lists
// a pattern of, unless files give them) and runs the check there, git answering as if the
// directory were the work tree root and its index, read by listing (the ls-files command line the
// check runs), listed those files. Each directory goes once the test file's cases are done.
export function sourceCheck(main: Main, listing: string, standIns: Record<string, string>) {
  const dirs: string[] = [];
  const restricted: string[] = [];
  afterAll(() => {
    for (const entry of restricted) fs.chmodSync(entry, 0o755);
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });
  return (files: Files, modes: Record<string, number> = {}) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'source-check-')));
    dirs.push(dir);
    const all: Files = { ...standIns, ...files };
    for (const [file, text] of Object.entries(all)) {
      if (text === null) continue;
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      if (typeof text === 'string') fs.writeFileSync(path.join(dir, file), text);
      else fs.symlinkSync(text.link, path.join(dir, file));
    }
    for (const [file, mode] of Object.entries(modes)) {
      restricted.push(path.join(dir, file));
      fs.chmodSync(path.join(dir, file), mode);
    }
    const git = answeringRun({
      'git rev-parse --show-toplevel': `${dir}\n`,
      [listing]: Object.keys(all).map(file => `${file}\0`).join(''),
    });
    return runMain(main, [], git.run, dir);
  };
}

// The lines of a source file, numbered from 1, as [line, text].
export const numbered = (lines: string[]) => lines.map((text, index) => [index + 1, text] as const);

// The places a check's findings point at, read from its stderr: each line opening with a path, a
// colon and horizontal whitespace opens a finding and gives `<file>:<line>` when a line number
// follows the path, else `<file>`; any other line continues a finding's text and gives none.
export const locationsOf = (stderr: string) => stderr.split('\n').flatMap(line => {
  const opening = /^(\S[^:]*?)(?::(\d+))?:[ \t]/.exec(line);
  if (opening === null) return [];
  return [opening[2] === undefined ? opening[1] : `${opening[1]}:${opening[2]}`];
});

// Whether the check failed with exactly one finding at each location expected (`<file>:<line>`,
// or `<file>` for a finding about the file as a whole): a case asserts where the check points, not
// how it words, orders or wraps its findings.
export function expectLocations(result: { code: number; stderr: string }, expected: string[]) {
  expect(result.code).toBe(1);
  expect(locationsOf(result.stderr).sort()).toEqual([...expected].sort());
}

// Whether the check failed with exactly one finding in each file expected, at whatever line.
export function expectFiles(result: { code: number; stderr: string }, expected: string[]) {
  expect(result.code).toBe(1);
  expect(locationsOf(result.stderr).map(location => location.replace(/:\d+$/, '')).sort()).toEqual([...expected].sort());
}

// expectLocations for findings of one file, at each line expected.
export const expectFindings = (result: { code: number; stderr: string }, file: string, lines: number[]) =>
  expectLocations(result, lines.map(line => `${file}:${line}`));
