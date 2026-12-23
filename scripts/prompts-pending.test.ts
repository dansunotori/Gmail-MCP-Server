import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pendingMain, pendingPrompts } from './prompts-pending.mjs';
import { gitIn, isolatedEnv, roadmapRepo, runScript } from './git-fixture.js';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));

const ROADMAP = '# Roadmap\n\n## 1. Imported item\n\nSource: `gmail-imported.md`\n\nBody.\n';

// Every script of this directory, copied into the scripts folder of the checkout at root.
function copyScripts(root: string) {
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const script of fs.readdirSync(SCRIPTS).filter(name => name.endsWith('.mjs'))) {
    fs.copyFileSync(path.join(SCRIPTS, script), path.join(root, 'scripts', script));
  }
}

// A new temporary directory, parent, holding a main checkout of a roadmap repository made with
// initArgs(parent), a linked worktree of it at trees/side, and the default prompts directory
// beside the main checkout holding one pending prompt.
function worktreeLayout(prefix: string, initArgs: (parent: string) => string[] = () => []) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const main = roadmapRepo('Gmail-MCP-Server-', ROADMAP, { parent, initArgs: initArgs(parent) });
  const worktree = path.join(parent, 'trees', 'side');
  gitIn(main)('worktree', 'add', '-q', '-b', 'side', worktree);
  const prompts = path.join(parent, 'figaro-pa-predecessor', 'docs', 'prompts');
  fs.mkdirSync(prompts, { recursive: true });
  fs.writeFileSync(path.join(prompts, 'gmail-pending.md'), '# Pending item\n\nBody.\n');
  return { parent, main, worktree };
}

describe('pendingPrompts in a repository', () => {
  let repo: string;
  let prompts: string;

  // main holds a roadmap with gmail-imported.md's Source line, then a commit ending with the
  // Prompt: token for gmail-landed.md; the prompts directory holds those two, a pending prompt
  // with a known modification time, and another server's prompt.
  beforeEach(() => {
    repo = roadmapRepo('prompts-pending-', ROADMAP, { commits: ['Carry out the landed prompt. Prompt: gmail-landed.md'] });
    prompts = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-pending-dir-'));
    fs.writeFileSync(path.join(prompts, 'gmail-imported.md'), '# Imported item\n\nBody.\n');
    fs.writeFileSync(path.join(prompts, 'gmail-landed.md'), '# Landed directly\n\nBody.\n');
    fs.writeFileSync(path.join(prompts, 'gmail-pending.md'), '# Pending item\n\nBody.\n');
    fs.writeFileSync(path.join(prompts, 'outlook-other.md'), '# Not ours\n');
    const modified = new Date('2026-11-01T10:00:00.000Z');
    fs.utimesSync(path.join(prompts, 'gmail-pending.md'), modified, modified);
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(prompts, { recursive: true, force: true });
  });

  it('lists only the prompt neither imported nor named by a commit on main, with its title and modification time, writing nothing', async () => {
    expect(await pendingPrompts(repo, prompts)).toEqual([{ name: 'gmail-pending.md', title: 'Pending item', modified: '2026-11-01T10:00:00.000Z' }]);
    expect(fs.readFileSync(path.join(repo, 'ROADMAP.md'), 'utf8')).toBe(ROADMAP);
  });

  it('leaves out a prompt imported on main after the checked-out branch left it', async () => {
    const git = gitIn(repo);
    git('branch', 'side');
    fs.writeFileSync(path.join(repo, 'ROADMAP.md'), `${ROADMAP}\n## 2. Pending item\n\nSource: \`gmail-pending.md\`\n`);
    git('commit', '-q', '-am', 'Import the pending prompt');
    git('checkout', '-q', 'side');
    fs.writeFileSync(path.join(prompts, 'gmail-other.md'), '# Other item\n\nBody.\n');
    expect((await pendingPrompts(repo, prompts))?.map(({ name }) => name)).toEqual(['gmail-other.md']);
  });

  const names = async () => (await pendingPrompts(repo, prompts))?.map(({ name }) => name);

  it('lists a prompt whose Source line an earlier pending prompt quotes in a fenced example', async () => {
    fs.writeFileSync(path.join(prompts, 'gmail-early.md'), '# Early item\n\n```markdown\nSource: `gmail-pending.md`\n```\n');
    expect(await names()).toEqual(['gmail-early.md', 'gmail-pending.md']);
  });

  it('lists a prompt whose Source line an item of the roadmap only quotes, while the item is open and once it is closed', async () => {
    const git = gitIn(repo);
    fs.writeFileSync(path.join(repo, 'ROADMAP.md'), `${ROADMAP}\n## 2. Quoting item\n\nSource: \`gmail-quoting.md\`\n\n\`\`\`markdown\nSource: \`gmail-pending.md\`\n\`\`\`\n`);
    git('commit', '-q', '-am', 'Import the quoting prompt');
    expect(await names()).toEqual(['gmail-pending.md']);
    fs.writeFileSync(path.join(repo, 'ROADMAP.md'), ROADMAP);
    git('commit', '-q', '-am', 'Close the quoting item');
    expect(await names()).toEqual(['gmail-pending.md']);
  });

  it('lists a prompt with no title by its name and modification time, beside the titled ones', async () => {
    fs.writeFileSync(path.join(prompts, 'gmail-untitled.md'), 'No heading here.\n');
    const modified = new Date('2026-11-02T10:00:00.000Z');
    fs.utimesSync(path.join(prompts, 'gmail-untitled.md'), modified, modified);
    expect(await pendingPrompts(repo, prompts)).toEqual([
      { name: 'gmail-pending.md', title: 'Pending item', modified: '2026-11-01T10:00:00.000Z' },
      { name: 'gmail-untitled.md', title: null, modified: '2026-11-02T10:00:00.000Z' },
    ]);
  });

  it('lists nothing where the Markdown parser is installed nowhere: exit 1 from the command line, and exit 0 with a note as the SessionStart hook', () => {
    // The fixture checkout, which is its own main checkout, has no node_modules in it or above it.
    copyScripts(repo);
    const script = path.join(repo, 'scripts', 'prompts-pending.mjs');
    const env = { ...isolatedEnv, CLAUDE_PROJECT_DIR: repo };
    const fromCommandLine = runScript(script, [prompts], { cwd: repo, env });
    expect(fromCommandLine.code).toBe(1);
    expect(fromCommandLine.stdout).toBe('');
    expect(fromCommandLine.stderr).not.toBe('');
    const asHook = runScript(script, ['--session-start', prompts], { cwd: repo, env, input: JSON.stringify({ cwd: repo }) });
    expect(asHook.code).toBe(0);
    expect(asHook.stdout).not.toBe('');
    expect(asHook.stdout).not.toContain('gmail-pending.md');
  });

  it('passes over a directory whose name is a prompt\'s, and lists a symbolic link to a prompt', async () => {
    fs.mkdirSync(path.join(prompts, 'gmail-folder.md'));
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-pending-linked-'));
    try {
      fs.writeFileSync(path.join(elsewhere, 'prompt.md'), '# Linked item\n\nBody.\n');
      fs.symlinkSync(path.join(elsewhere, 'prompt.md'), path.join(prompts, 'gmail-linked.md'));
      expect(await names()).toEqual(['gmail-linked.md', 'gmail-pending.md']);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('refuses a file given as the prompts directory', async () => {
    const refused = await pendingMain([path.join(prompts, 'gmail-pending.md')], repo);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain('gmail-pending.md');
  });

  it('lists a prompt whose title runs over two lines on one line, the spaces of inline code kept', async () => {
    fs.writeFileSync(path.join(prompts, 'gmail-pending.md'), 'Pending\nitem\n=====\n\nBody.\n');
    fs.writeFileSync(path.join(prompts, 'gmail-quoted.md'), 'Run `echo "a\n  b"`\n=====\n\nBody.\n');
    expect((await pendingPrompts(repo, prompts))?.map(({ title }) => title)).toEqual(['Pending item', 'Run `echo "a   b"`']);
  });

  it('lists the others when a prompt it has already recorded is a link whose target it may not read', async () => {
    const locked = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-pending-locked-'));
    try {
      fs.writeFileSync(path.join(locked, 'prompt.md'), '# Imported item\n\nBody.\n');
      fs.rmSync(path.join(prompts, 'gmail-imported.md'));
      fs.symlinkSync(path.join(locked, 'prompt.md'), path.join(prompts, 'gmail-imported.md'));
      fs.chmodSync(locked, 0o000);
      expect(await names()).toEqual(['gmail-pending.md']);
    } finally {
      fs.chmodSync(locked, 0o700);
      fs.rmSync(locked, { recursive: true, force: true });
    }
  });

  it('refuses a given directory that is missing, naming it, and more than one directory', async () => {
    const missing = path.join(prompts, 'no-such-dir');
    const refused = await pendingMain([missing], repo);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain(missing);
    expect((await pendingMain([prompts, prompts], repo)).exitCode).toBe(2);
  });
});

describe('pendingMain with no argument', () => {
  let parent: string;
  let worktree: string;
  let main: string;

  beforeEach(() => {
    ({ parent, main, worktree } = worktreeLayout('prompts-pending-parent-'));
  });

  afterEach(() => {
    fs.rmSync(parent, { recursive: true, force: true });
  });

  it('reads the prompts directory beside the main checkout from a linked worktree, even when GIT_DIR names another repository', async () => {
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(os.tmpdir(), 'no-such-repository.git');
    try {
      const listed = await pendingMain([], worktree);
      expect(listed.exitCode).toBe(0);
      expect(listed.stdout).toContain('gmail-pending.md');
      expect(listed.stdout).toContain('Pending item');
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  it('names the default prompts directory it looked for when that directory is missing, exiting 0, in a line that does not read as an empty directory\'s', () => {
    const prompts = path.join(parent, 'figaro-pa-predecessor', 'docs', 'prompts');
    const run = () => runScript(path.join(SCRIPTS, 'prompts-pending.mjs'), [], { cwd: worktree, env: isolatedEnv });
    fs.rmSync(path.join(prompts, 'gmail-pending.md'));
    const empty = run();
    expect(empty.code).toBe(0);
    expect(empty.stderr).toBe('');
    expect(empty.stdout.trim()).toBe('no pending prompts');
    fs.rmSync(path.join(parent, 'figaro-pa-predecessor'), { recursive: true, force: true });
    const listed = run();
    expect(listed.code).toBe(0);
    expect(listed.stderr).toBe('');
    const lines = listed.stdout.split('\n').filter(line => line !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(prompts);
    // `missing` is the state token AGENTS.md documents for this line, checked as `no pending
    // prompts` is above and as the refusals below check EACCES and ENOTDIR.
    expect(lines[0]).toContain('missing');
    expect(listed.stdout.trim()).not.toBe(empty.stdout.trim());
  });

  it('as the SessionStart hook, prints nothing when the default prompts directory is missing, exiting 0', () => {
    fs.rmSync(path.join(parent, 'figaro-pa-predecessor'), { recursive: true, force: true });
    const listed = runScript(path.join(SCRIPTS, 'prompts-pending.mjs'), ['--session-start'], {
      cwd: main,
      env: { ...isolatedEnv, CLAUDE_PROJECT_DIR: main },
      input: JSON.stringify({ cwd: worktree }),
    });
    expect(listed).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('refuses, naming it and the reason, a default prompts directory it may not reach, and a given one', async () => {
    const figaro = path.join(parent, 'figaro-pa-predecessor');
    const prompts = path.join(figaro, 'docs', 'prompts');
    fs.chmodSync(figaro, 0o000);
    try {
      const fromDefault = await pendingMain([], worktree);
      expect(fromDefault.exitCode).toBe(2);
      expect(fromDefault.stdout).toBe('');
      expect(fromDefault.stderr).toContain(prompts);
      expect(fromDefault.stderr).toContain('EACCES');
      const given = await pendingMain([prompts], worktree);
      expect(given.exitCode).toBe(2);
      expect(given.stderr).toContain('EACCES');
    } finally {
      fs.chmodSync(figaro, 0o755);
    }
  });

  it('refuses, naming it and the reason, a default prompts directory under a file, and one whose entries it may not read', async () => {
    const docs = path.join(parent, 'figaro-pa-predecessor', 'docs');
    const prompts = path.join(docs, 'prompts');
    fs.chmodSync(prompts, 0o311);
    try {
      const unreadable = await pendingMain([], worktree);
      expect(unreadable.exitCode).toBe(2);
      expect(unreadable.stderr).toContain(prompts);
      expect(unreadable.stderr).toContain('EACCES');
      expect((await pendingMain([prompts], worktree)).stderr).toContain('EACCES');
    } finally {
      fs.chmodSync(prompts, 0o755);
    }
    fs.rmSync(docs, { recursive: true, force: true });
    fs.writeFileSync(docs, 'not a directory\n');
    const underFile = await pendingMain([], worktree);
    expect(underFile.exitCode).toBe(2);
    expect(underFile.stderr).toContain(prompts);
    expect(underFile.stderr).toContain('ENOTDIR');
  });

  it('refuses, naming it, a file where the default prompts directory should be, listing nothing', async () => {
    const prompts = path.join(parent, 'figaro-pa-predecessor', 'docs', 'prompts');
    fs.rmSync(prompts, { recursive: true, force: true });
    fs.writeFileSync(prompts, 'not a directory\n');
    const refused = await pendingMain([], worktree);
    expect(refused.exitCode).toBe(2);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain(prompts);
  });

  it('reads the history of the worktree it runs in, leaving out a prompt imported and closed there only', async () => {
    const git = gitIn(worktree);
    fs.writeFileSync(path.join(worktree, 'ROADMAP.md'), `${ROADMAP}\n## 2. Pending item\n\nSource: \`gmail-pending.md\`\n`);
    git('commit', '-q', '-am', 'Import the pending prompt in the worktree');
    fs.writeFileSync(path.join(worktree, 'ROADMAP.md'), ROADMAP);
    git('commit', '-q', '-am', 'Close it');
    fs.writeFileSync(path.join(parent, 'figaro-pa-predecessor', 'docs', 'prompts', 'gmail-other.md'), '# Other item\n\nBody.\n');
    const listed = await pendingMain([], worktree);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('gmail-other.md');
    expect(listed.stdout).not.toContain('gmail-pending.md');
  });

  it('as the SessionStart hook, reads the worktree the hook input names even when GIT_DIR names another repository', () => {
    const git = gitIn(worktree);
    fs.writeFileSync(path.join(worktree, 'ROADMAP.md'), `${ROADMAP}\n## 2. Pending item\n\nSource: \`gmail-pending.md\`\n`);
    git('commit', '-q', '-am', 'Import the pending prompt in the worktree');
    fs.writeFileSync(path.join(parent, 'figaro-pa-predecessor', 'docs', 'prompts', 'gmail-other.md'), '# Other item\n\nBody.\n');
    const listed = runScript(path.join(SCRIPTS, 'prompts-pending.mjs'), ['--session-start'], {
      cwd: main,
      env: { ...isolatedEnv, CLAUDE_PROJECT_DIR: main, GIT_DIR: path.join(os.tmpdir(), 'no-such-repository.git') },
      input: JSON.stringify({ cwd: worktree }),
    });
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain('gmail-other.md');
    expect(listed.stdout).not.toContain('gmail-pending.md');
  });

  it('as the SessionStart hook launched from the main checkout, reads the worktree the hook input names with its own Markdown parser', () => {
    // The main checkout, which holds every script, has no node_modules in it or above it; the
    // worktree the session works in has this repository's.
    copyScripts(main);
    fs.symlinkSync(path.join(SCRIPTS, '..', 'node_modules'), path.join(worktree, 'node_modules'));
    const listed = runScript(path.join(main, 'scripts', 'prompts-pending.mjs'), ['--session-start'], {
      cwd: main,
      env: { ...isolatedEnv, CLAUDE_PROJECT_DIR: main },
      input: JSON.stringify({ cwd: worktree }),
    });
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain('gmail-pending.md');
    expect(listed.stdout).toContain('Pending item');
  });

  it('reads titles with the main checkout\'s Markdown parser from a worktree with no dependencies installed', () => {
    // The main checkout has this repository's node_modules; the worktree, which holds every
    // script, has none in it or above it.
    fs.symlinkSync(path.join(SCRIPTS, '..', 'node_modules'), path.join(main, 'node_modules'));
    copyScripts(worktree);
    const listed = runScript(path.join(worktree, 'scripts', 'prompts-pending.mjs'), [], { cwd: worktree, env: isolatedEnv });
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain('gmail-pending.md');
    expect(listed.stdout).toContain('Pending item');
  });
});

describe('pendingMain in a repository whose git dir is kept apart', () => {
  let parent: string;
  let main: string;
  let worktree: string;
  let storage: string;

  // The main checkout's git dir is under another temporary directory, so the prompts directory is
  // found beside the main checkout only, never beside the git dir.
  beforeEach(() => {
    storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-pending-storage-')));
    ({ parent, main, worktree } = worktreeLayout('prompts-pending-apart-', () => ['--separate-git-dir', path.join(storage, 'repo.git')]));
  });

  afterEach(() => {
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(storage, { recursive: true, force: true });
  });

  it('lists the default directory beside the main checkout, run from the main checkout', async () => {
    const listed = await pendingMain([], main);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('gmail-pending.md');
  });

  it('from a linked worktree, names the git dir git gives in place of the main checkout, listing nothing, and lists a directory given', async () => {
    const refused = await pendingMain([], worktree);
    expect(refused.exitCode).toBe(2);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain(path.join(storage, 'repo.git'));
    const listed = await pendingMain([path.join(parent, 'figaro-pa-predecessor', 'docs', 'prompts')], worktree);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('gmail-pending.md');
  });
});
