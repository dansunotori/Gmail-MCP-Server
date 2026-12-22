import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STEPS } from './verify.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootPackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const ALL_STEPS = ['lockfile:lint', 'ignored:check', 'roadmap:check', 'duplicates:check', 'typecheck', 'test', 'audit', 'graph:check', 'install-cli'];

// A project whose verify script is this one's and whose scripts directory is this one's, and
// whose steps are harmless scripts that print `ran <step>` and pass, except the step the FAIL
// variable names, which exits with the code CODE holds, or, when CODE is 'signal', stops the npm
// that runs it with KILL, a signal npm cannot catch and forward as it does TERM.
let fixture: string;
beforeAll(() => {
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-fixture-'));
  fs.symlinkSync(path.join(root, 'scripts'), path.join(fixture, 'scripts'));
  fs.writeFileSync(path.join(fixture, 'step.sh'), [
    'echo "ran $1"',
    '[ "$1" = "$FAIL" ] || exit 0',
    '[ "$CODE" = signal ] && kill -KILL "$PPID" && exit 0',
    'exit "$CODE"',
    '',
  ].join('\n'));
  const scripts = Object.fromEntries(ALL_STEPS.map(step => [step, `sh ./step.sh ${step}`]));
  fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ name: 'verify-fixture', private: true, scripts: { ...scripts, verify: rootPackage.scripts.verify } }));
});
afterAll(() => fs.rmSync(fixture, { recursive: true, force: true }));

// Runs a shell command line, such as `npm run verify -- --from test`, in the fixture project
// with the real npm, failing the step fail names. Returns the exit code, the steps that ran in
// order and stderr.
function runCommand(command: string, fail?: { step: string; code: number | 'signal' }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('npm_')));
  const result = spawnSync('/bin/sh', ['-c', command], { cwd: fixture, env: { ...env, FAIL: fail?.step ?? '', CODE: String(fail?.code ?? 0) }, encoding: 'utf8' });
  const steps = [...result.stdout.matchAll(/^ran (\S+)$/gm)].map(match => match[1]);
  return { status: result.status, steps, stderr: result.stderr };
}

// `npm run verify -- <args>`, --silent keeping npm's own lines, which repeat the arguments, off
// stderr so that what is left there is verify's and the steps'.
const runVerify = (args: string[], fail?: { step: string; code: number | 'signal' }) =>
  runCommand(['npm run --silent verify', ...(args.length > 0 ? ['--', ...args] : [])].join(' '), fail);

// How many commands a failure gives, each on an indented line of its own, and the exit code and
// steps of running the first as printed.
function runCommandGiven(stderr: string) {
  const commands = stderr.split('\n').filter(line => /^\s+\S/.test(line));
  const { status, steps } = runCommand(commands[0] ?? 'false');
  return { commands: commands.length, status, steps };
}

// The npm processes each run starts take a few hundred milliseconds apiece.
const NPM_TIMEOUT = 60_000;

// The steps AGENTS.md's sentence on npm run verify names, in its order: each `npm test` or
// `npm run <step>` between "it runs" and "in that order".
function documentedSteps(agents: string): string[] {
  const sentence = agents.match(/Before each commit run `npm run verify`: it runs (.*?) in that order/)?.[1] ?? '';
  return [...sentence.matchAll(/`npm (?:run )?([\w:-]+)`/g)].map(match => match[1]);
}

describe('verify.mjs', () => {
  it('checks for tracked ignored files after the lockfile lint, as CI does', () => {
    expect(STEPS.indexOf('ignored:check')).toBe(STEPS.indexOf('lockfile:lint') + 1);
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(packageJson.scripts['ignored:check']).toBe('node scripts/check-ignored.mjs');
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toMatch(/run: npm run lockfile:lint\n\n\s+- name: [^\n]+\n\s+run: npm run ignored:check\n/);
  });

  it('runs the duplicate-code check and the typecheck before the test suite', () => {
    expect(STEPS.indexOf('duplicates:check')).toBeLessThan(STEPS.indexOf('test'));
    expect(STEPS.indexOf('typecheck')).toBeLessThan(STEPS.indexOf('test'));
  });

  it('audits dependencies with the command the CI step runs', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(packageJson.scripts.audit).toBe('npm audit --audit-level=high');
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toMatch(/- name: Audit dependencies\n\s+run: npm run audit\n/);
  });

  it('is described in AGENTS.md by the same steps in the same order, and a step out of step there is caught', () => {
    const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    expect(documentedSteps(agents)).toEqual(STEPS);
    const step = '`npm run graph:check` and ';
    expect(agents).toContain(step);
    expect(documentedSteps(agents.replace(step, 'and '))).toEqual(STEPS.filter(name => name !== 'graph:check'));
    expect(documentedSteps(agents.replace(step, '`npm run graph:check`, `npm run extra` and '))).not.toEqual(STEPS);
    expect(documentedSteps('')).toEqual([]);
  });

  it('runs the checks every change needs, each a package script, in order, ending with the CLI rebuild, and exits 0 when all pass', () => {
    const { status, steps } = runVerify([]);
    expect(status).toBe(0);
    expect(steps).toEqual(ALL_STEPS);
    for (const step of steps) expect(rootPackage.scripts[step], step).toBeDefined();
  }, NPM_TIMEOUT);

  it('stops at the first failing step, exits with its code, names the steps not run and gives the command that resumes from it', () => {
    const { status, steps, stderr } = runVerify([], { step: 'test', code: 3 });
    expect(status).toBe(3);
    expect(steps).toEqual(['lockfile:lint', 'ignored:check', 'roadmap:check', 'duplicates:check', 'typecheck', 'test']);
    for (const step of ['audit', 'graph:check', 'install-cli']) expect(stderr, step).toContain(step);
    expect(runCommandGiven(stderr)).toEqual({ commands: 1, status: 0, steps: ['test', 'audit', 'graph:check', 'install-cli'] });
  }, NPM_TIMEOUT);

  it('exits 1 for a step that ends without an exit code, as when a signal stops it, and gives the command that resumes from it', () => {
    const { status, steps, stderr } = runVerify(['--from', 'install-cli'], { step: 'install-cli', code: 'signal' });
    expect(status).toBe(1);
    expect(steps).toEqual(['install-cli']);
    expect(runCommandGiven(stderr)).toEqual({ commands: 1, status: 0, steps: ['install-cli'] });
  }, NPM_TIMEOUT);

  it('with --from <step> runs only that step and those after it', () => {
    const { status, steps } = runVerify(['--from', 'graph:check']);
    expect(status).toBe(0);
    expect(steps).toEqual(['graph:check', 'install-cli']);
  }, NPM_TIMEOUT);

  it('refuses a step it does not hold, exiting 2, naming it and every step it holds and running none', () => {
    const { status, steps, stderr } = runVerify(['--from', 'no-such-step']);
    expect(status).toBe(2);
    expect(steps).toEqual([]);
    expect(stderr).toContain('no-such-step');
    for (const step of ALL_STEPS) expect(stderr, step).toContain(step);
  }, NPM_TIMEOUT);

  it('refuses arguments other than one --from <step>, exiting 2, naming the option it takes and running none', () => {
    for (const args of [['--from'], ['--form', 'test'], ['test'], ['--from', 'test', 'audit']]) {
      const { status, steps, stderr } = runVerify(args);
      expect(status, args.join(' ')).toBe(2);
      expect(steps).toEqual([]);
      expect(stderr).toContain('--from');
    }
  }, NPM_TIMEOUT);
});
