#!/usr/bin/env node
// Lists this server's prompts (gmail-*.md in a prompts directory) that are still pending: by
// import-prompts' own rules, neither imported into ROADMAP.md, now or before, nor named by a
// commit on main ending with a `Prompt: <file>` token. Each is printed with its title and
// modification time; nothing is written.
//
// Three directories are kept apart: the active checkout, whose roadmap and history decide what is
// pending (the working directory, or with --session-start the cwd of the SessionStart hook input
// on stdin); the main checkout, beside which the default prompts directory sits and whose
// installed Markdown parser serves a worktree without one; and this script's own folder, which
// only holds the code.
//
//   npm run prompts:pending -- [<prompts-dir>]
//   node scripts/prompts-pending.mjs --session-start [<prompts-dir>]   (hook input JSON on stdin)
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { judgedDir, runIn } from './ci-gate.mjs';
import { historyOf, titleOf, waitingPrompts } from './prompt-sources.mjs';
import { runCaptured, runDirectly, withoutGitLocation } from './script-support.mjs';

// The prompts directory read when none is given, relative to the main checkout's root.
export const DEFAULT_PROMPTS_DIR = '../figaro-pa-predecessor/docs/prompts';

const PARSER = 'mdast-util-from-markdown';

// git in the checkout at cwd, its output; git reads that checkout's repository whatever
// repository the inherited environment names.
const gitIn = (cwd, args) => runCaptured('git', args, { cwd, env: withoutGitLocation(process.env) });

// The root of the checkout holding cwd.
const checkoutRoot = cwd => gitIn(cwd, ['rev-parse', '--show-toplevel']).trim();

// The main working tree of the repository holding the checkout at root, as { path }, or as
// { unknown: gitDir } when git cannot name it. The checkout at root is the main one when its own
// git dir is the common one. Otherwise git lists the main working tree first among the worktrees,
// except in a repository whose git dir is kept apart from its main checkout (git init
// --separate-git-dir): that git dir holds no path back to the checkout, so git lists the git dir
// in its place, and a linked worktree cannot reach the main checkout at all.
function mainWorkingTree(root) {
  const [gitDir, commonDir] = gitIn(root, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']).trim().split('\n');
  if (gitDir === commonDir) return { path: root };
  const first = gitIn(root, ['worktree', 'list', '--porcelain']).split('\n')[0];
  const listed = first.startsWith('worktree ') ? first.slice('worktree '.length) : commonDir;
  return listed === commonDir ? { unknown: commonDir } : { path: listed };
}

// The Markdown parser installed for the first of bases that has one (resolved as from a file in
// that directory), else null. A base where the parser does not resolve is passed over; a parser
// that resolves but fails to load is an error.
async function markdownParser(bases) {
  for (const base of bases) {
    let resolved;
    try {
      resolved = createRequire(path.join(base, 'noop.js')).resolve(PARSER);
    } catch {
      continue;
    }
    return /** @type {{ fromMarkdown: (markdown: string) => any }} */ (await import(pathToFileURL(resolved).href)).fromMarkdown;
  }
  return null;
}

// The pending prompts in promptsDir for the checkout at root, in file-name order, each with its
// name, its title (null when it has none) and its modification time; null when no Markdown parser
// is installed, for this script, in the checkout or in the main checkout, to decide which are
// pending.
/**
 * @param {string} root
 * @param {string} promptsDir
 * @returns {Promise<Array<{ name: string, title: string | null, modified: string }> | null>}
 */
export async function pendingPrompts(root, promptsDir) {
  const main = mainWorkingTree(root);
  const fromMarkdown = await markdownParser([path.dirname(fileURLToPath(import.meta.url)), root, ...('path' in main ? [main.path] : [])]);
  if (fromMarkdown === null) return null;
  const roadmap = fs.readFileSync(path.join(root, 'ROADMAP.md'), 'utf-8');
  return waitingPrompts({ promptsDir, roadmap, ...historyOf(root, fromMarkdown), fromMarkdown }).map(name => {
    const file = path.join(promptsDir, name);
    return { name, title: titleOf(fs.readFileSync(file, 'utf-8'), fromMarkdown), modified: fs.statSync(file).mtime.toISOString() };
  });
}

const USAGE = 'usage: npm run prompts:pending -- [<prompts-dir>]\n';

// What is at dir: 'directory' when it is one whose entries can be read, 'missing' when nothing is
// there, 'not a directory', or the code of the error that kept it from being reached or read
// (EACCES, or ENOTDIR when a file stands where a directory on the way should be), so a path it may
// not read is never taken for a missing one.
function directoryAt(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return 'not a directory';
    fs.readdirSync(dir);
    return 'directory';
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error).code;
    return code === 'ENOENT' ? 'missing' : code ?? String(error);
  }
}

// The one report of a prompts directory that cannot be listed: its path and what directoryAt found
// there ('missing', 'not a directory' or an error code), so every such state reads alike.
const noPromptsDirectory = (dir, found) => `prompts:pending: no prompts directory ${dir}: ${found}\n`;

const NO_PARSER =`prompts:pending: ${PARSER}, the Markdown parser, is installed neither for this script, nor in this checkout, nor in the main checkout, so no prompt is listed; run npm ci\n`;

const noMainCheckout = gitDir => `prompts:pending: git gives the git dir ${gitDir} in place of the main checkout, as the repository keeps its git dir apart from it, so the default prompts directory beside the main checkout cannot be found; pass the prompts directory\n`;

// The script run with args from the directory cwd: its exit code, stdout and stderr. With no
// argument it reads the default prompts directory and, when that directory is missing, names it
// and says so, exiting 0, except for the SessionStart hook, which is silent on a machine without
// it; a path given that is not a directory is an error. When it cannot list, with no Markdown parser or no main checkout to find
// the default directory by, it says why: on stdout with exit 0 for the SessionStart hook, whose
// stdout is the session's context, and on stderr with a non-zero exit otherwise.
/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {{ sessionStart?: boolean }} [options]
 */
export async function pendingMain(args, cwd, { sessionStart = false } = {}) {
  const cannot = (message, exitCode) => (sessionStart ? { exitCode: 0, stdout: message, stderr: '' } : { exitCode, stdout: '', stderr: message });
  if (args.length > 1) return { exitCode: 2, stdout: '', stderr: USAGE };
  const root = checkoutRoot(cwd);
  let promptsDir;
  if (args.length === 0) {
    const main = mainWorkingTree(root);
    if ('unknown' in main) return cannot(noMainCheckout(main.unknown), 2);
    promptsDir = path.resolve(main.path, DEFAULT_PROMPTS_DIR);
    const found = directoryAt(promptsDir);
    if (found === 'missing') return { exitCode: 0, stdout: sessionStart ? '' : noPromptsDirectory(promptsDir, found), stderr: '' };
    if (found !== 'directory') return cannot(noPromptsDirectory(promptsDir, found), 2);
  } else {
    promptsDir = path.resolve(cwd, args[0]);
    const found = directoryAt(promptsDir);
    if (found !== 'directory') return { exitCode: 2, stdout: '', stderr: noPromptsDirectory(promptsDir, found) };
  }
  const pending = await pendingPrompts(root, promptsDir);
  if (pending === null) return cannot(NO_PARSER, 1);
  if (pending.length === 0) return { exitCode: 0, stdout: 'no pending prompts\n', stderr: '' };
  const stdout = `Gmail prompts in ${promptsDir} neither imported into ROADMAP.md nor named by a Prompt: commit on main:\n`
    + pending.map(({ name, title, modified }) => `- ${name}${title === null ? '' : `: ${title}`} (modified ${modified})\n`).join('');
  return { exitCode: 0, stdout, stderr: '' };
}

// The checkout the SessionStart hook reads, by the CI gate's rule: the hook input's cwd (stdin)
// when it is the project Claude Code names or one of its worktrees, otherwise the project.
function hookCwd() {
  let input = {};
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    // Run by hand without hook input: the project, or the working directory.
  }
  return judgedDir(typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : undefined, process.env.CLAUDE_PROJECT_DIR, runIn);
}

if (runDirectly(import.meta.url)) {
  const args = process.argv.slice(2);
  const sessionStart = args[0] === '--session-start';
  const result = await pendingMain(sessionStart ? args.slice(1) : args, sessionStart ? hookCwd() : process.cwd(), { sessionStart });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
