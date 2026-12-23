#!/usr/bin/env node
// The checks every change runs before it is committed, as one command (npm run verify): each
// npm script in order, stopping at the first that fails with its exit code. The quick checks
// come before the test suite, so a failure they find is reported without the suite running
// first. The CLI rebuild comes last, since the CLIs are links into dist and a change not rebuilt
// is not what they run.
import { spawnSync } from 'child_process';
import { runDirectly } from './script-support.mjs';

export const STEPS = ['lockfile:lint', 'ignored:check', 'roadmap:check', 'html-parsing:check', 'markdown-parsing:check', 'duplicates:check', 'typecheck', 'test', 'audit', 'graph:check', 'install-cli'];

// Runs each step through run(step), which returns its exit code (null when it ended without
// one, as when a signal stops it). Returns 0 when every step passes, else the failing step's
// exit code (1 without one), after logging which step failed and which were not run, then the
// command that resumes from the failed step on an indented line of its own, so that it can be
// copied and run as it stands.
function runSteps(steps, run, log) {
  for (const [index, step] of steps.entries()) {
    const status = run(step);
    if (status === 0) continue;
    const rest = steps.slice(index + 1);
    const outcome = status === null ? 'with no exit code' : `with exit code ${status}`;
    log(`verify: npm run ${step} failed ${outcome}${rest.length > 0 ? `; later steps not run: ${rest.join(', ')}` : ''}; resume with:`);
    log(`  npm run verify -- --from ${step}`);
    return status ?? 1;
  }
  return 0;
}

// Runs STEPS through runSteps, from the step `--from <step>` names to the end when args hold
// one, else every step. Returns 2, running nothing, for a step STEPS does not hold and for any
// arguments other than none or one `--from <step>`.
function verify(args, run, log) {
  if (args.length === 0) return runSteps(STEPS, run, log);
  if (args.length !== 2 || args[0] !== '--from') {
    log('usage: npm run verify [-- --from <step>]');
    return 2;
  }
  const start = STEPS.indexOf(args[1]);
  if (start === -1) {
    log(`verify: no step named ${args[1]}; the steps are ${STEPS.join(', ')}`);
    return 2;
  }
  return runSteps(STEPS.slice(start), run, log);
}

const npmRun = step => {
  const result = spawnSync('npm', ['run', step], { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status;
};

if (runDirectly(import.meta.url)) {
  process.exitCode = verify(process.argv.slice(2), npmRun, line => process.stderr.write(`${line}\n`));
}
