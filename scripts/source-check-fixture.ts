// What the tests of the source checks (check-html-parsing.mjs, check-markdown-parsing.mjs) share:
// a check run with --json on files written to a directory of their own, git answering for it,
// and the assertions on where the findings it gives point.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { answeringRun, runMain } from './git-fixture.js';
import { runCaptured } from './script-support.mjs';

type Main = Parameters<typeof runMain>[0];
type Files = Record<string, string | null | { link: string }>;

// A runner of the check main: called with files (path to text, null for a file the index lists
// but the working tree lacks, or { link } for a symbolic link to that path), modes (a path's
// permissions) and the check's arguments (--json unless given), it writes them to a new directory under parent (the temporary directory unless
// given) with the stand-ins (the files the check lists a pattern of, unless files give them) and
// runs the check there, git answering as if the directory were the work tree root and its index,
// read by listing (the ls-files command line the check runs), listed those files. Once the check
// has run, or anything before it has thrown, the modes set are put back, the last set first, so
// that a path under a closed directory is reached, and the directory goes.
export function sourceCheck(main: Main, listing: string, standIns: Record<string, string>, parent: string = os.tmpdir()) {
  return (files: Files, modes: Record<string, number> = {}, args: string[] = ['--json']) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'source-check-')));
    const restricted: string[] = [];
    try {
      const all: Files = { ...standIns, ...files };
      for (const [file, text] of Object.entries(all)) {
        if (text === null) continue;
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        if (typeof text === 'string') fs.writeFileSync(path.join(dir, file), text);
        else fs.symlinkSync(text.link, path.join(dir, file));
      }
      for (const [file, mode] of Object.entries(modes)) {
        fs.chmodSync(path.join(dir, file), mode);
        restricted.push(path.join(dir, file));
      }
      const git = answeringRun({
        'git rev-parse --show-toplevel': `${dir}\n`,
        [listing]: Object.keys(all).map(file => `${file}\0`).join(''),
      });
      return runMain(main, args, git.run, dir);
    } finally {
      for (const entry of restricted.reverse()) fs.chmodSync(entry, 0o755);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

// The case that the check main passes in silence on the repository's own tracked tree, git itself
// answering: the files it reads all go through the type checker, which takes some seconds.
export function itPassesOnTheTrackedTree(main: Main) {
  it('passes on the tracked tree', () => {
    const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
    expect(runMain(main, [], runCaptured, repo)).toEqual({ code: 0, stderr: '', stdout: '' });
  }, 60_000);
}

// The lines of a source file, numbered from 1, as [line, text].
export const numbered = (lines: string[]) => lines.map((text, index) => [index + 1, text] as const);

type Result = { code: number; stderr: string; stdout: string };

// A finding as a check run with --json gives it.
export type JsonFinding = { file: string; copy: string | null; line: number | null; kind: string; text: string };

// The findings of a check run with --json, read from its stdout.
export const findingsOf = (result: Result): JsonFinding[] => JSON.parse(result.stdout);

// Whether the check, run with --json, passed: no finding, nothing on stderr, exit 0.
export function expectPassed(result: Result) {
  expect({ code: result.code, stderr: result.stderr, findings: findingsOf(result) }).toEqual({ code: 0, stderr: '', findings: [] });
}

// Whether the check, run with --json, failed with exactly the findings expected, in whatever
// order, and nothing on stderr.
export function expectFailed(result: Result, expected: unknown[]) {
  expect({ code: result.code, stderr: result.stderr }).toEqual({ code: 1, stderr: '' });
  const findings = findingsOf(result);
  expect(findings).toHaveLength(expected.length);
  expect(findings).toEqual(expect.arrayContaining(expected));
}

// Whether the check, run with --json, failed with exactly one finding at each location expected
// (`<file>:<line>`, or `<file>` for a finding about the file as a whole): a case asserts where the
// check points, not how it words or orders its findings.
export function expectLocations(result: Result, expected: string[]) {
  expect(result.code).toBe(1);
  expect(findingsOf(result).map(({ file, line }) => (line === null ? file : `${file}:${line}`)).sort()).toEqual([...expected].sort());
}

// Whether the check, run with --json, failed with exactly one finding in each file expected, at
// whatever line.
export function expectFiles(result: Result, expected: string[]) {
  expect(result.code).toBe(1);
  expect(findingsOf(result).map(({ file }) => file).sort()).toEqual([...expected].sort());
}

// expectLocations for findings of one file, at each line expected.
export const expectFindings = (result: Result, file: string, lines: number[]) =>
  expectLocations(result, lines.map(line => `${file}:${line}`));
