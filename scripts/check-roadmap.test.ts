import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyToolEdit, findCompletionLanguage, main, runCommitHook, runHook } from './check-roadmap.mjs';
import { closeItem } from './roadmap-close.mjs';
import { answeringRun, fixtureRepo, gitIn, isolatedEnv as isolated, runMain, runScript, withoutInheritedGitEnv } from './git-fixture.js';
import { runCaptured } from './script-support.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-roadmap.mjs');
const phrases = (markdown: string) => findCompletionLanguage(markdown).map((finding: { phrase: string }) => finding.phrase);

// Whether actual holds exactly the expected values, each once, in whatever order.
function expectInAnyOrder(actual: unknown[], expected: unknown[]) {
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected));
}

// Items 1, 2 and 5, the comment recording 4, and the same roadmap with item 5 deleted by hand.
const items = '# Roadmap\n\n<!-- highest item number: 4 -->\n\n## 1. First\n\nOne.\n\n## 2. Second\n\nTwo.\n\n## 5. Fifth\n\nFive.\n';
const handClosed5 = items.replace('\n## 5. Fifth\n\nFive.\n', '');

describe('findCompletionLanguage', () => {
  it.each(['fixed', 'shipped', 'landed', 'merged', 'resolved', 'implemented', 'now', 'no longer', 'previously', 'Fixed'])('finds %s', (word) => {
    expect(phrases(`## 1. Item\n\nThis was ${word} last week.`)).toEqual([word]);
  });

  it('gives the line of a finding', () => {
    expect(findCompletionLanguage('# Roadmap\n\nIt is fixed.')).toEqual([{ line: 3, phrase: 'fixed' }]);
  });

  it('finds ticked boxes, struck-through text and status markers', () => {
    expect(phrases('- [x] item\n- [X] item')).toEqual(['[x]', '[X]']);
    expect(phrases('~~old plan~~')).toEqual(['~~old plan~~']);
    expect(phrases('**Done:** yes ✅ COMPLETE')).toEqual(['**Done:**', '✅', 'COMPLETE']);
  });

  it('leaves open-work wording alone', () => {
    expect(phrases('Done when:\n\n- The tool is not yet implemented, and not implemented in the CLI.\n- Complete the flow for now and for later.')).toEqual([]);
  });

  it('exempts fenced code blocks and inline code', () => {
    expect(phrases('Run `git log --grep fixed` first.\n\n```\nfixed in 1.2\n```\n\nAfter the fence it is fixed.')).toEqual(['fixed']);
  });

  it('closes a fence only on the same character at least as long, so a longer fence can quote a shorter one', () => {
    expect(phrases('````markdown\n```\nfixed\n```\n````\n\nAfter it, merged.')).toEqual(['merged']);
    expect(phrases('~~~\n```\nfixed\n~~~\n\nmerged')).toEqual(['merged']);
    expect(phrases('```\nfixed\n```js\nstill code: fixed\n```')).toEqual([]);
  });

  it('exempts a code span that crosses a line break within a paragraph, keeping line numbers', () => {
    expect(findCompletionLanguage('Run `git log --grep\nfixed` to inspect.\nIt merged.')).toEqual([{ line: 3, phrase: 'merged' }]);
    // A blank line ends the paragraph, so a backtick before it opens no span after it.
    expect(phrases('A stray ` here.\n\nfixed` after the break.')).toEqual(['fixed']);
  });

  it('reads a backtick line whose info string holds a backtick as inline code, not a fence', () => {
    expect(findCompletionLanguage('```git log --grep fixed```\n\nThis was shipped.')).toEqual([{ line: 3, phrase: 'shipped' }]);
  });

  it('a tilde fence whose info string holds a backtick is still a fence', () => {
    expect(phrases('~~~ a`b\nfixed\n~~~\nmerged')).toEqual(['merged']);
  });

  it('reads CRLF line endings like LF ones, so a CRLF fence both exempts its code and ends', () => {
    expect(phrases('~~~text\r\nfixed\r\n~~~\r\n')).toEqual([]);
    expect(phrases('~~~\nexample\n~~~\r\n\r\nThis is shipped.\r\n')).toEqual(['shipped']);
  });

  it('exempts a fence inside a block quote or a list item, and checks the prose after the container ends', () => {
    expect(phrases('> ~~~text\n> fixed\n> ~~~')).toEqual([]);
    expect(phrases('- Example:\n\n    ~~~text\n    fixed\n    ~~~')).toEqual([]);
    expect(phrases('- Example:\n\n  ~~~text\n  sample\n\nThis is shipped.\n')).toEqual(['shipped']);
  });

  it('finds words in a block quote and markers in a list', () => {
    expect(phrases('> It was merged.\n\n- [x] item\n- ~~struck~~')).toEqual(['merged', '[x]', '~~struck~~']);
  });

  it('matches an inline code span by its own delimiter length, so it may hold a shorter backtick run', () => {
    expect(phrases('Run ``fixed ` marker`` next.')).toEqual([]);
    expect(phrases('A ``span`` then fixed and `x`.')).toEqual(['fixed']);
    expect(phrases('An unmatched `` leaves fixed checked.')).toEqual(['fixed']);
  });
});

describe('applyToolEdit', () => {
  it('gives the file as a Write or an Edit would leave it, or null when the edit does not apply', () => {
    expect(applyToolEdit('old', 'Write', { content: 'new' })).toBe('new');
    expect(applyToolEdit('a b a', 'Edit', { old_string: 'a', new_string: 'c' })).toBe('c b a');
    expect(applyToolEdit('a b a', 'Edit', { old_string: 'a', new_string: 'c', replace_all: true })).toBe('c b c');
    expect(applyToolEdit('a', 'Edit', { old_string: 'z', new_string: 'c' })).toBeNull();
    expect(applyToolEdit('a', 'Read', {})).toBeNull();
  });
});

// A project directory on disk holding the working ROADMAP.md the tests write; git is a stub.
describe('check-roadmap.mjs', () => {
  const clean = '# Roadmap\n\n## 1. Open item\n\nDone when:\n\n- It works.\n';
  const finished = '# Roadmap\n\nThis is shipped.\n';
  const open = '# Roadmap\n\nOpen work.\n';
  const merged = '# Roadmap\n\nIt merged.\n';
  const staged = 'ROADMAP.md (staged):3: "shipped"';
  let dir: string;
  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-roadmap-')));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const roadmap = () => path.join(dir, 'ROADMAP.md');
  const setWorking = (content: string) => {
    fs.rmSync(roadmap(), { recursive: true, force: true });
    fs.writeFileSync(roadmap(), content);
  };
  // git's answers for a staged ROADMAP.md (none when null) and HEAD's (none when null), its work
  // tree being dir.
  const gitWithStaged = (content: string | null, head: string | null = null) => answeringRun({
    'git rev-parse --show-toplevel': `${dir}\n`,
    'git ls-files --stage -- :(top)ROADMAP.md': content === null ? '' : '100644 0123456789abcdef0123456789abcdef01234567 0\tROADMAP.md\n',
    ...(content === null ? {} : { 'git show :ROADMAP.md': content }),
    'git cat-file --batch': head === null ? 'HEAD:ROADMAP.md missing\n' : `${'a'.repeat(40)} blob ${Buffer.byteLength(head)}\n${head}\n`,
  });
  const cli = (args: string[], git = answeringRun(), cwd = dir) => runMain(main, args, git.run, cwd);
  // The command line run with --json, which writes nothing to stderr: its exit code and the
  // findings its stdout gives.
  const json = (args: string[], git = answeringRun(), cwd = dir) => {
    const { code, stderr, stdout } = cli([...args, '--json'], git, cwd);
    expect(stderr).toBe('');
    return { code, findings: JSON.parse(stdout) as Array<{ file: string; copy: string | null; line: number | null; kind: string; text: string; heldBy?: string }> };
  };
  // The staged check of a staged roadmap against HEAD's, the working copy the one given, else the
  // staged one.
  const stagedAgainst = (staged: string, head: string, working = staged) => {
    setWorking(working);
    return json(['--staged'], gitWithStaged(staged, head));
  };
  // The hook reads the project from CLAUDE_PROJECT_DIR, which a run inside a Claude Code session
  // inherits pointing at this repository; it is passed as dir here.
  const hook = (toolName: string, toolInput: Record<string, unknown>, cwd = dir) =>
    runHook({ cwd, tool_name: toolName, tool_input: toolInput }, { CLAUDE_PROJECT_DIR: dir });
  const commitHook = (command: string, git: ReturnType<typeof answeringRun>, cwd = dir) =>
    runCommitHook({ cwd, tool_name: 'Bash', tool_input: { command } }, git.run);

  it('passes a clean roadmap and fails one reporting finished work, naming the line and phrase', () => {
    setWorking(clean);
    expect(json([roadmap()])).toEqual({ code: 0, findings: [] });
    fs.appendFileSync(roadmap(), '\nThis is shipped.\n');
    expect(json([roadmap()])).toEqual({ code: 1, findings: [{ file: roadmap(), copy: null, line: 9, kind: 'finished-work', text: expect.stringContaining('shipped') }] });
  });

  it('with --json, before or after the file, gives a word reporting finished work on stdout as its file, line, kind and the text it prints on stderr without the option, with the same exit code', () => {
    setWorking(finished);
    const failed = json([roadmap()]);
    expect(failed).toEqual({ code: 1, findings: [{ file: roadmap(), copy: null, line: 3, kind: 'finished-work', text: expect.any(String) }] });
    expect(JSON.parse(cli(['--json', roadmap()]).stdout)).toEqual(failed.findings);
    expect(cli([roadmap()])).toEqual({ code: 1, stderr: `${failed.findings[0].text}\n`, stdout: '' });
    setWorking(clean);
    expect(json([roadmap()])).toEqual({ code: 0, findings: [] });
  });

  it('with --json, gives an item record that names its file without a code span as a source-record finding at its line', () => {
    setWorking('# Roadmap\n\n## 1. Item\n\nSource: gmail-example.md\n');
    expect(json([roadmap()])).toEqual({ code: 1, findings: [{ file: roadmap(), copy: null, line: 5, kind: 'source-record', text: expect.any(String) }] });
  });

  it('with --json, --staged gives each finding the copy it is about, and a copy that cannot be read as an unreadable finding about the whole file', () => {
    fs.rmSync(roadmap(), { recursive: true, force: true });
    fs.mkdirSync(roadmap());
    const failed = json(['--staged'], gitWithStaged(finished));
    expect(failed.code).toBe(1);
    expectInAnyOrder(failed.findings, [
      { file: 'ROADMAP.md', copy: 'staged', line: 3, kind: 'finished-work', text: expect.any(String) },
      { file: 'ROADMAP.md', copy: 'working', line: null, kind: 'unreadable', text: expect.any(String) },
    ]);
  });

  it('gives a roadmap file it cannot read as an unreadable finding about the whole file, with --json and on stderr without it, exiting 1', () => {
    const missing = path.join(dir, 'absent.md');
    const failed = json([missing]);
    expect(failed).toEqual({ code: 1, findings: [{ file: missing, copy: null, line: null, kind: 'unreadable', text: expect.any(String) }] });
    expect(cli([missing])).toEqual({ code: 1, stderr: `${failed.findings[0].text}\n`, stdout: '' });
  });

  it('as a hook, denies an edit to ROADMAP.md whose result reports finished work', () => {
    setWorking(clean);
    expect(hook('Edit', { file_path: roadmap(), old_string: '- It works.', new_string: '- It works. Fixed.' })).toContain('"Fixed"');
  });

  it('as a hook, names the line of a heading without an item number in a roadmap whose lines end in a lone carriage return', () => {
    setWorking(clean);
    const denied = hook('Write', { file_path: roadmap(), content: '# Roadmap\r\r## Notes\r\rIt is fixed.\r' });
    expect(denied).toMatch(/ROADMAP\.md\D+3\b/);
    expect(denied).toMatch(/ROADMAP\.md\D+5\b/);
  });

  it('as a hook, finds a word reporting finished work just before a code span in a roadmap that opens with a byte-order mark', () => {
    setWorking(clean);
    expect(hook('Write', { file_path: roadmap(), content: '﻿It is fixed`x` here.\n' })).toMatch(/ROADMAP\.md\D+1\b/);
  });

  it('as a hook, allows a word reporting finished work inside a code span in a roadmap that opens with a byte-order mark', () => {
    setWorking(clean);
    expect(hook('Write', { file_path: roadmap(), content: '﻿Run `y merged` here.\n' })).toBeUndefined();
  });

  it('as a hook, refuses an item record that names its file without a code span, naming its line', () => {
    setWorking(clean);
    const denied = hook('Write', { file_path: roadmap(), content: '# Roadmap\n\n## 1. Item\n\nSource: gmail-example.md\n' });
    expect(denied).toMatch(/ROADMAP\.md\D+5\b/);
  });

  it('as a hook, refuses an item record that leaves a second reading of its file name, naming its line', () => {
    setWorking(clean);
    const records = [
      // Text straight after the span, which a backtick in the file name may have closed early.
      'Source: `gmail-a`b.md`',
      'Source: `gmail-a`+b.md`',
      'Source: `gmail-a`*b*.md`',
      'Source: `gmail-quote-`<!--.md`',
      'Source: `gmail-example.md`.',
      // A backtick in the note, which may close a longer span from the record's opening backtick.
      'Source: `gmail-a` b.md`',
      'Source: `gmail-a` (see `b`)',
    ];
    for (const record of records) {
      const denied = hook('Write', { file_path: roadmap(), content: `# Roadmap\n\n## 1. Item\n\n${record}\n` });
      expect(denied, record).toMatch(/ROADMAP\.md\D+5\b/);
    }
  });

  it('as a hook, allows a record with nothing after its span, or whitespace and a note without a backtick', () => {
    setWorking(clean);
    const records = [
      '# Roadmap',
      '',
      '## 1. Ticked',
      '',
      'Source: ``gmail-a`b.md``',
      '',
      '## 2. Wrapped',
      '',
      'Source: `gmail-follow',
      'up.md`',
      '',
      // The record directly under its heading, no blank line between.
      '## 3. Tight',
      'Source: `gmail-tight.md`',
      '',
      '## 4. Noted',
      '',
      'Source: `gmail-noted.md` (related: issue #48)',
      '',
      '## 7. Annotated',
      '',
      'Source: `gmail-annotated.md` <!-- related: issue #48 -->',
      '',
      '## 6. Empty',
      '',
    ].join('\n');
    expect(hook('Write', { file_path: roadmap(), content: records })).toBeUndefined();
  });

  it('as a hook, allows a clean edit, a write to another file and an edit that does not apply', () => {
    setWorking(clean);
    expect(hook('Edit', { file_path: roadmap(), old_string: '- It works.', new_string: '- It works offline.' })).toBeUndefined();
    expect(hook('Write', { file_path: path.join(dir, 'README.md'), content: 'Fixed.' })).toBeUndefined();
    expect(hook('Edit', { file_path: roadmap(), old_string: 'missing', new_string: 'Fixed.' })).toBeUndefined();
  });

  it('as a hook, resolves a relative file path against the session directory in the payload', () => {
    expect(hook('Write', { file_path: '../ROADMAP.md', content: '# Roadmap\n\nAll merged.\n' }, path.join(dir, 'sub'))).toContain('"merged"');
  });

  it('--staged checks the staged ROADMAP.md, not the working copy, naming it at the root from any directory', () => {
    setWorking(open);
    const git = gitWithStaged(finished);
    const failed = json(['--staged'], git, path.join(dir, 'sub'));
    expect(failed).toEqual({ code: 1, findings: [{ file: 'ROADMAP.md', copy: 'staged', line: 3, kind: 'finished-work', text: expect.any(String) }] });
    expect(git.calls.map(call => [call.line, call.cwd])).toEqual([
      ['git ls-files --stage -- :(top)ROADMAP.md', path.join(dir, 'sub')],
      ['git show :ROADMAP.md', path.join(dir, 'sub')],
      ['git rev-parse --show-toplevel', path.join(dir, 'sub')],
      ['git cat-file --batch', path.join(dir, 'sub')],
    ]);

    setWorking(merged);
    expect(cli(['--staged'], gitWithStaged(open)).code).toBe(0);
  });

  it('--staged passes when no ROADMAP.md is staged', () => {
    setWorking(finished);
    const git = gitWithStaged(null);
    expect(cli(['--staged'], git).code).toBe(0);
    expect(git.calls.map(call => call.line)).toEqual(['git ls-files --stage -- :(top)ROADMAP.md']);
  });

  it('as a commit hook, denies a git commit whose staged ROADMAP.md reports finished work, reading it at the work tree root', () => {
    setWorking(open);
    const git = gitWithStaged(finished);
    expect(commitHook('git commit -m "Update"', git, path.join(dir, 'sub'))).toContain(staged);
    expect(git.calls.slice(1).map(call => [call.line, call.cwd])).toEqual([
      ['git ls-files --stage -- :(top)ROADMAP.md', dir],
      ['git show :ROADMAP.md', dir],
      ['git cat-file --batch', dir],
    ]);
  });

  it('as a commit hook, checks the working copy too, which commit -a records', () => {
    setWorking(merged);
    expect(commitHook('git commit -am "Update"', gitWithStaged(open))).toContain('ROADMAP.md (working copy):3: "merged"');
  });

  it('allows a commit when staged and working copies are clean', () => {
    setWorking(open);
    expect(commitHook('git commit -m x', gitWithStaged(open))).toBeUndefined();
  });

  it('as a commit hook, denies with the findings already collected when a roadmap cannot be read', () => {
    fs.rmSync(roadmap(), { recursive: true, force: true });
    fs.mkdirSync(roadmap());
    const reason = commitHook('git commit -m x', gitWithStaged(finished));
    expect(reason).toContain(staged);
    expect(reason).toContain('ROADMAP.md (working copy): cannot be read');
  });

  it('fails a roadmap with a ## heading that holds no item number or repeats one, naming each', () => {
    setWorking('# Roadmap\n\n## 1. First\n\n## Second\n\n## 1. Again\n');
    const failed = json([roadmap()]);
    expect(failed.code).toBe(1);
    expectInAnyOrder(failed.findings, [
      { file: roadmap(), copy: null, line: 5, kind: 'numbering', text: expect.stringContaining('## Second') },
      { file: roadmap(), copy: null, line: 7, kind: 'numbering', text: expect.stringContaining('## 1. Again') },
    ]);
  });

  it('fails a roadmap with a ## heading whose number roadmap:close cannot close, zero or written with a leading zero, naming each', () => {
    setWorking('# Roadmap\n\n## 0. Bare\n\n## 00. Zero\n\n## 07. Padded\n\n## 8. Plain\n');
    const failed = json([roadmap()]);
    expect(failed.code).toBe(1);
    expectInAnyOrder(failed.findings.map(({ line, kind }) => [line, kind]), [[3, 'numbering'], [5, 'numbering'], [7, 'numbering']]);
  });

  it('--staged refuses a staged roadmap dropping an item HEAD holds above the number its comment records, naming it and roadmap:close', () => {
    setWorking(handClosed5);
    const failed = json(['--staged'], gitWithStaged(handClosed5, items));
    expect(failed).toEqual({ code: 1, findings: [{ file: 'ROADMAP.md', copy: 'staged', line: null, kind: 'dropped-item', heldBy: 'HEAD', text: expect.stringContaining('npm run roadmap:close -- 5') }] });
    expect(failed.findings[0].text).toContain('## 5. Fifth');
  });

  it('--staged refuses a staged roadmap holding an item under another number than the working copy gives it', () => {
    const working = `${items}\n## 7. Seventh\n\nSeven.\n`;
    const failed = stagedAgainst(`${items}\n## 6. Seventh\n\nSeven.\n`, items, working);
    expect(failed).toEqual({ code: 1, findings: [{ file: 'ROADMAP.md', copy: 'staged', line: null, kind: 'dropped-item', heldBy: 'working', text: expect.stringContaining('7. Seventh') }] });
    expect(failed.findings[0].text).toContain('roadmap:close -- 7');
  });

  it.each([
    ['written two ways', '05. Other work'],
    ['written the same way twice', '5. Again'],
  ])('--staged refuses a staged roadmap dropping one of two items HEAD holds under one number %s, and passes once its comment records the number', (_, dropped) => {
    const legacy = `${items}\n## ${dropped}\n\nAlso five.\n`;
    const failed = stagedAgainst(items, legacy);
    expect(failed).toEqual({ code: 1, findings: [{ file: 'ROADMAP.md', copy: 'staged', line: null, kind: 'dropped-item', heldBy: 'HEAD', text: expect.stringContaining(dropped) }] });
    expect(failed.findings[0].text).not.toContain('5. Fifth');
    const recorded = items.replace('highest item number: 4', 'highest item number: 5');
    expect(stagedAgainst(recorded, legacy)).toEqual({ code: 0, findings: [] });
  });

  it('--staged names the item a staged roadmap drops of two HEAD holds under one number, the other kept whichever comes first', () => {
    const legacy = `${items}\n## 5. Again\n\nAlso five.\n`;
    const failed = stagedAgainst(items.replace('## 5. Fifth\n\nFive.', '## 5. Again\n\nAlso five.'), legacy);
    expect(failed).toEqual({ code: 1, findings: [{ file: 'ROADMAP.md', copy: 'staged', line: null, kind: 'dropped-item', heldBy: 'HEAD', text: expect.stringContaining('5. Fifth') }] });
    expect(failed.findings[0].text).not.toContain('5. Again');
  });

  it('as a commit hook, refuses a staged roadmap dropping an item only the working copy holds', () => {
    setWorking(items);
    const reason = commitHook('git commit -m x', gitWithStaged(handClosed5, handClosed5));
    expect(reason).toContain('drops "## 5. Fifth", which ROADMAP.md (working copy) holds');
    expect(reason).toContain('npm run roadmap:close -- 5');
  });

  it.each([
    ['above the number its comment records, raising it', 5],
    ['below the number its comment records, leaving it', 2],
  ])('passes a staged roadmap closing an item with closeItem %s', (_, n) => {
    const closed = closeItem(items, n).markdown as string;
    setWorking(closed);
    expect(json(['--staged'], gitWithStaged(closed, items))).toEqual({ code: 0, findings: [] });
  });

  it('as a commit hook, denies a commit whose target repository is not in its text, and ignores a command that is not a commit', () => {
    expect(commitHook('git status && git commit -m x', answeringRun())).toContain('cannot be checked against ROADMAP.md');
    expect(commitHook('git status', answeringRun())).toBeUndefined();
  });
});

// git itself answering the staged check: HEAD is read with git cat-file, before and after the
// first commit.
describe('check-roadmap.mjs --staged in a repository', () => {
  withoutInheritedGitEnv();
  let repo: string;
  beforeAll(() => {
    repo = fixtureRepo('check-roadmap-repo-');
  });
  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });
  const stage = (content: string) => {
    fs.writeFileSync(path.join(repo, 'ROADMAP.md'), content);
    gitIn(repo)('add', 'ROADMAP.md');
    const { code, stderr, stdout } = runMain(main, ['--staged', '--json'], runCaptured, repo);
    return { code, stderr, findings: JSON.parse(stdout) };
  };

  it('passes before any commit, refuses an item deleted by hand from HEAD\'s roadmap, and passes it closed with closeItem', () => {
    expect(stage(items)).toEqual({ code: 0, stderr: '', findings: [] });
    gitIn(repo)('commit', '-q', '-m', 'add');
    expect(stage(handClosed5)).toEqual({
      code: 1,
      stderr: '',
      findings: [{ file: 'ROADMAP.md', copy: 'staged', line: null, kind: 'dropped-item', heldBy: 'HEAD', text: expect.stringContaining('## 5. Fifth') }],
    });
    expect(stage(closeItem(items, 5).markdown as string)).toEqual({ code: 0, stderr: '', findings: [] });
  });
});

// The script as Claude Code runs it, a node process reading the payload on stdin.
describe('check-roadmap.mjs commit hook wiring', () => {
  it.each([
    ['git status', undefined],
    ['git status && git commit -m x', 'deny'],
  ])('answers %s with %s', (command, decision) => {
    const output = runScript(script, ['--commit-hook'], {
      cwd: os.tmpdir(),
      env: isolated,
      input: JSON.stringify({ cwd: os.tmpdir(), tool_name: 'Bash', tool_input: { command } }),
    }).stdout;
    if (decision === undefined) expect(output).toBe('');
    else expect(JSON.parse(output).hookSpecificOutput.permissionDecision).toBe(decision);
  });
});

describe('the project hook configuration', () => {
  it('runs the roadmap and duplicate-code commit hooks for every git command, so git -C and git -c commits reach them', () => {
    const settings = JSON.parse(fs.readFileSync(path.join(path.dirname(script), '..', '.claude', 'settings.json'), 'utf8'));
    const bash = settings.hooks.PreToolUse.filter((entry: { matcher: string }) => entry.matcher === 'Bash')
      .flatMap((entry: { hooks: Array<{ if?: string; command: string }> }) => entry.hooks);
    for (const name of ['check-roadmap.mjs', 'check-duplicates.mjs']) {
      const hooks = bash.filter((hook: { command: string }) => hook.command.includes(name) && hook.command.includes('--commit-hook'));
      expect(hooks.map((hook: { if?: string }) => hook.if), name).toEqual(['Bash(git *)']);
    }
  });
});
