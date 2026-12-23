import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { highestNumberInRoadmapHistory, importPrompts, namedByCommitOnMain, runImport } from './import-prompts.mjs';
import { closeItem } from './roadmap-close.mjs';
import { headingTexts } from '../src/cli/test-fixtures.js';
import { fixtureRepo, gitIn, roadmapRepo } from './git-fixture.js';

const ROADMAP = '# Roadmap\n\nWork to implement, in order.\n\n## 7. Script to import prompts\n\nBody.\n\n## 12. Another item\n\nBody.\n';

const PROMPT = '# Errors that say why\n\nA failed call prints an error.\n\n## Contract\n\n- One line.\n\n## Done when\n\n- Live, it works.\n';

// For the tests of the enclosing describe: a repository and a prompts directory that setUp makes
// before each test and that are removed after it.
function repoAndPrompts(setUp: () => { repo: string; prompts: string }) {
  const state = { repo: '', prompts: '' };
  beforeEach(() => {
    Object.assign(state, setUp());
  });
  afterEach(() => {
    fs.rmSync(state.repo, { recursive: true, force: true });
    fs.rmSync(state.prompts, { recursive: true, force: true });
  });
  return state;
}

// The text of each level-two heading of a Markdown document, as a CommonMark parser reads it, and
// whether it sits on one line.
const headingsOf = (markdown: string) => fromMarkdown(markdown).children
  .flatMap(node => (node.type === 'heading' && node.depth === 2 ? [{ text: toString(node), oneLine: node.position?.start.line === node.position?.end.line }] : []));

// The headings of the repository's ROADMAP.md items.
const itemHeadings = (repo: string) => headingsOf(fs.readFileSync(path.join(repo, 'ROADMAP.md'), 'utf8')).map(({ text }) => text);

describe('importPrompts', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-prompts-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, content: string) => fs.writeFileSync(path.join(dir, name), content);
  const never = () => false;

  it('appends a new gmail prompt verbatim under the next number, its headings one level down, and ignores other servers\' prompts', () => {
    write('gmail-error-detail.md', PROMPT);
    write('outlook-event-body.md', '# Outlook item\n\nNot ours.\n');
    write('gmail-notes.txt', '# Not a prompt\n');
    const { roadmap, added } = importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never });
    expect(added).toEqual(['gmail-error-detail.md']);
    expect(roadmap).toBe(`${ROADMAP}\n## 13. Errors that say why\n\nSource: \`gmail-error-detail.md\`\n\nA failed call prints an error.\n\n### Contract\n\n- One line.\n\n### Done when\n\n- Live, it works.\n`);
    expect(roadmap).not.toContain('Outlook item');
  });

  it('adds nothing the second time it runs against the same prompts', () => {
    write('gmail-error-detail.md', PROMPT);
    const first = importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never });
    const second = importPrompts({ promptsDir: dir, roadmap: first.roadmap, imported: never });
    expect(second.added).toEqual([]);
    expect(second.roadmap).toBe(first.roadmap);
  });

  it('skips a prompt an open item records with a note after its Source line', () => {
    write('gmail-annotated.md', '# Annotated\n\nA.\n');
    write('gmail-new.md', '# New item\n\nBody.\n');
    const roadmap = `${ROADMAP}\n## 13. Annotated\n\nSource: \`gmail-annotated.md\` (related: issue #48)\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual(['gmail-new.md']);
  });

  it('records a prompt whose file name holds backticks so a second run adds nothing', () => {
    write('gmail-explain-`body`.md', '# Explain\n\nBody.\n');
    const first = importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never });
    expect(first.added).toEqual(['gmail-explain-`body`.md']);
    expect(importPrompts({ promptsDir: dir, roadmap: first.roadmap, imported: never }).added).toEqual([]);
  });

  it('writes the item heading of a prompt whose title runs over two lines on one line', () => {
    write('gmail-two-lines.md', 'Title on\ntwo lines\n=====\n\nBody.\n');
    const { roadmap, added } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(added).toEqual(['gmail-two-lines.md']);
    expect(headingsOf(roadmap)).toEqual([{ text: '1. Title on two lines', oneLine: true }]);
  });

  it('skips a prompt an item records on the line right after its heading, or with punctuation after its name', () => {
    write('gmail-tight.md', '# Tight\n\nBody.\n');
    write('gmail-stopped.md', '# Stopped\n\nBody.\n');
    const roadmap = `${ROADMAP}\n## 13. Tight\nSource: \`gmail-tight.md\`\n\n## 14. Stopped\n\nSource: \`gmail-stopped.md\`.\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual([]);
  });

  it('reads one record as the one prompt its code span names as CommonMark reads it, never as a longer name holding a backtick', () => {
    write('gmail-example.md', '# Example\n\nBody.\n');
    write('gmail-example.md`notes.md', '# Notes\n\nBody.\n');
    const roadmap = `${ROADMAP}\n## 13. Example\n\nSource: \`gmail-example.md\`notes.md\`\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual(['gmail-example.md`notes.md']);
  });

  it('imports a prompt whose Source paragraph follows a list or a paragraph placed right under an item heading', () => {
    write('gmail-after-list.md', '# After a list\n\nBody.\n');
    write('gmail-after-text.md', '# After text\n\nBody.\n');
    const roadmap = `${ROADMAP}\n## 13. Listed\n- first\n\nSource: \`gmail-after-list.md\`\n\n## 14. Told\nIntro.\n\nSource: \`gmail-after-text.md\`\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual(['gmail-after-list.md', 'gmail-after-text.md']);
  });

  it('refuses, naming it, a last prompt whose unclosed fence would swallow whatever is added after it', () => {
    write('gmail-a.md', '# First\n\n```\nnever closed\n');
    expect(() => importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never })).toThrow(/gmail-a\.md/);
  });

  it('reads the title of a prompt that opens with a byte-order mark whole', () => {
    write('gmail-marked.md', '﻿# Marked title\n\nBody.\n');
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(headingsOf(roadmap).map(({ text }) => text)).toEqual(['1. Marked title']);
  });

  it('imports a prompt an item names only further down, or in a second paragraph after its record', () => {
    write('gmail-later.md', '# Later\n\nBody.\n');
    write('gmail-quoted.md', '# Quoted\n\nBody.\n');
    const roadmap = `${ROADMAP}\n## 13. Item\n\nIntro.\n\nSource: \`gmail-later.md\`\n\n## 14. Real\nSource: \`gmail-real.md\`\n\nSource: \`gmail-quoted.md\`\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual(['gmail-later.md', 'gmail-quoted.md']);
  });

  it('refuses, naming it, a prompt whose unclosed fence would swallow the item after it', () => {
    write('gmail-a.md', '# First\n\n```\nnever closed\n');
    write('gmail-b.md', '# Second\n\nB.\n');
    expect(() => importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never })).toThrow(/gmail-a\.md/);
  });

  it('adds nothing, and refuses nothing, when no prompt waits, an unclosed fence in the roadmap notwithstanding', () => {
    expect(importPrompts({ promptsDir: dir, roadmap: `${ROADMAP}\n\`\`\`\nnever closed\n`, imported: never }).added).toEqual([]);
  });

  it('skips a prompt a roadmap opening with a byte-order mark records on the line right after its heading', () => {
    write('gmail-tight.md', '# Tight\n\nBody.\n');
    const roadmap = `﻿## 1. Tight\nSource: \`gmail-tight.md\`\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual([]);
  });

  it('records a prompt whose item heading CommonMark reads as closed by trailing hashes, so a second run adds nothing', () => {
    write('gmail-hashes.md', '# ### ###\n\nBody.\n');
    const first = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(first.added).toEqual(['gmail-hashes.md']);
    expect(importPrompts({ promptsDir: dir, roadmap: first.roadmap, imported: never }).added).toEqual([]);
  });

  it('imports a prompt whose Source line follows a fenced example placed right under an item heading', () => {
    write('gmail-fenced.md', '# Fenced\n\nBody.\n');
    const roadmap = `${ROADMAP}\n## 13. Example\n\`\`\`markdown\nshown\n\`\`\`\n\nSource: \`gmail-fenced.md\`\n`;
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual(['gmail-fenced.md']);
  });

  it('imports a prompt whose Source line an earlier prompt quotes in a fenced example', () => {
    write('gmail-a.md', '# First\n\n```markdown\nSource: `gmail-b.md`\n```\n');
    write('gmail-b.md', '# Second\n\nB.\n');
    const { added } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(added).toEqual(['gmail-a.md', 'gmail-b.md']);
  });

  it('imports a prompt whose Source line an open item of the roadmap quotes in a fenced example', () => {
    write('gmail-b.md', '# Second\n\nB.\n');
    const roadmap = '# Roadmap\n\n## 1. First\n\nSource: `gmail-a.md`\n\n```markdown\nSource: `gmail-b.md`\n```\n';
    expect(importPrompts({ promptsDir: dir, roadmap, imported: never }).added).toEqual(['gmail-b.md']);
  });

  it('numbers several new prompts in file-name order, starting at 1 in a roadmap with no items', () => {
    write('gmail-b.md', '# Second\n\nB.\n');
    write('gmail-a.md', '# First\n\nA.\n');
    const { roadmap, added } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(added).toEqual(['gmail-a.md', 'gmail-b.md']);
    expect(roadmap).toBe('# Roadmap\n\n## 1. First\n\nSource: `gmail-a.md`\n\nA.\n\n## 2. Second\n\nSource: `gmail-b.md`\n\nB.\n');
  });

  it('leaves headings inside fenced code as written, a longer fence quoting a shorter one included', () => {
    write('gmail-fenced.md', '# Fenced\n\n````markdown\n```\n## Inside\n```\n## Still inside\n````\n\n## Outside\n');
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(roadmap).toContain('```\n## Inside\n```\n## Still inside\n````\n\n### Outside\n');
  });

  it('treats a backtick line whose info string holds a backtick as text, so the headings after it still move down', () => {
    write('gmail-inline.md', '# Inline\n\n```npm test```\n\n## Contract\n');
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(roadmap).toContain('```npm test```\n\n### Contract\n');
  });

  it('moves only top-level headings down, leaving those quoted in a block quote or inside a list item', () => {
    write('gmail-nested.md', '# Nested\r\n\r\n> ## Quoted\r\n\r\n- item\r\n\r\n  ~~~\r\n  ## In code\r\n  ~~~\r\n\r\n## Top\r\n');
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(roadmap).toContain('> ## Quoted\n');
    expect(roadmap).toContain('  ## In code\n');
    expect(roadmap).toContain('\n### Top\n');
  });

  it('moves a second top-level heading, ATX or setext, two levels down, so the item holds no "## " line besides its own', () => {
    write('gmail-two-titles.md', '# Title\n\nIntro.\n\n# Second\n\nBody.\n\nThird\n=====\n\n## Sub\n');
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: '# Roadmap\n', imported: never });
    expect(roadmap).toBe('# Roadmap\n\n## 1. Title\n\nSource: `gmail-two-titles.md`\n\nIntro.\n\n### Second\n\nBody.\n\n### Third\n\n### Sub\n');
  });

  it('numbers a new prompt above the highest number the roadmap ever held when that is above every open item', () => {
    write('gmail-new.md', '# New item\n\nBody.\n');
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never, highestUsed: 20 });
    expect(roadmap).toContain('## 21. New item\n');
  });

  it('numbers each of successive imports above the reservation of its own roadmap', () => {
    write('gmail-new.md', '# New item\n\nBody.\n');
    for (const [reserved, expected] of [[30, '31. New item'], [12, '13. New item'], [30, '31. New item']] as const) {
      const { roadmap } = importPrompts({ promptsDir: dir, roadmap: `# Roadmap\n\n<!-- highest item number: ${reserved} -->\n`, imported: never });
      expect(headingsOf(roadmap).map(({ text }) => text), String(reserved)).toEqual([expected]);
    }
  });

  it('numbers a new prompt above a highest-number comment that a Unicode line or paragraph separator ends', () => {
    write('gmail-new.md', '# New item\n\nBody.\n');
    for (const separator of [' ', ' ']) {
      const { roadmap } = importPrompts({ promptsDir: dir, roadmap: `# Roadmap\n\n<!-- highest item number: 60 -->${separator}\n`, imported: never });
      expect(headingsOf(roadmap).map(({ text }) => text), JSON.stringify(separator)).toEqual(['61. New item']);
    }
  });

  it('numbers a prompt imported after an uncommitted highest item was closed above that item, not with its number', () => {
    write('gmail-new.md', '# New item\n\nBody.\n');
    const closed = closeItem('# Roadmap\n\n## 1. First\n\nOne.\n\n## 2. Uncommitted\n\nTwo.\n', 2).markdown as string;
    const { roadmap } = importPrompts({ promptsDir: dir, roadmap: closed, imported: never });
    expect(headingTexts(roadmap, 2)).toEqual(['1. First', '3. New item']);
  });

  it('refuses a prompt with no title line, naming the file', () => {
    write('gmail-untitled.md', 'No heading here.\n');
    expect(() => importPrompts({ promptsDir: dir, roadmap: ROADMAP, imported: never }))
      .toThrow(/gmail-untitled\.md/);
  });
});

describe('runImport over roadmap history', () => {
  // The history: commit 1 adds items 1 and 2, the second recording gmail-old.md with a note after
  // its Source line and quoting the Source line of gmail-quoted.md in a fenced example; commit 2
  // closes item 2, the highest-numbered one, with roadmap:close. Commits 3 to 5 move the one
  // Source line of gmail-moved.md from a fenced example in item 3 to the record of item 4 and back,
  // so its count in ROADMAP.md never changes. The prompts directory holds those prompts and a new one.
  const state = repoAndPrompts(() => {
    const repo = fixtureRepo('import-prompts-repo-');
    const git = gitIn(repo);
    const commit = (roadmap: string, message: string) => {
      fs.writeFileSync(path.join(repo, 'ROADMAP.md'), roadmap);
      git('add', 'ROADMAP.md');
      git('commit', '-q', '-m', message);
    };
    const opened = '# Roadmap\n\n## 1. First\n\nOne.\n\n## 2. Item\n\nSource: `gmail-old.md` (related: issue #48)\n\n```markdown\nSource: `gmail-quoted.md`\n```\n';
    commit(opened, 'Add items 1 and 2');
    const closed = closeItem(opened, 2).markdown as string;
    commit(closed, 'Close item 2');
    commit(`${closed}\n## 3. Example\n\n\`\`\`markdown\nSource: \`gmail-moved.md\`\n\`\`\`\n`, 'Quote the moved prompt');
    commit(`${closed}\n## 3. Example\n\nNone.\n\n## 4. Moved\n\nSource: \`gmail-moved.md\`\n`, 'Record the moved prompt');
    commit(`${closed}\n## 3. Example\n\n\`\`\`markdown\nSource: \`gmail-moved.md\`\n\`\`\`\n`, 'Quote the moved prompt again');
    const prompts = fs.mkdtempSync(path.join(os.tmpdir(), 'import-prompts-'));
    for (const name of ['gmail-old.md', 'gmail-quoted.md', 'gmail-moved.md', 'gmail-new.md']) {
      fs.writeFileSync(path.join(prompts, name), `# ${name}\n\nBody.\n`);
    }
    return { repo, prompts };
  });

  it('adds only the prompts no committed item recorded, a quoted one included, above every number history held, and records them', () => {
    expect(runImport(state.repo, state.prompts)).toEqual(['gmail-new.md', 'gmail-quoted.md']);
    expect(itemHeadings(state.repo)).toEqual(['1. First', '3. Example', '5. gmail-new.md', '6. gmail-quoted.md']);
    expect(runImport(state.repo, state.prompts)).toEqual([]);
  });

  it('reads a record in a past ROADMAP.md whose code span wraps the file name across a line, as the parser reads it', () => {
    const git = gitIn(state.repo);
    const before = fs.readFileSync(path.join(state.repo, 'ROADMAP.md'), 'utf8');
    fs.writeFileSync(path.join(state.prompts, 'gmail-follow up.md'), '# Follow up\n\nBody.\n');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), `${before}\n## 9. Follow up\n\nSource: \`gmail-follow\nup.md\`\n`);
    git('commit', '-q', '-am', 'Record the wrapped prompt');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), before);
    git('commit', '-q', '-am', 'Close it');
    expect(runImport(state.repo, state.prompts)).toEqual(['gmail-new.md', 'gmail-quoted.md']);
  });

  it('reads an item imported and closed on a branch whose merge left ROADMAP.md as it was, and numbers above it', () => {
    const git = gitIn(state.repo);
    const before = fs.readFileSync(path.join(state.repo, 'ROADMAP.md'), 'utf8');
    git('checkout', '-q', '-b', 'side');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), `${before}\n## 9. Merged\n\nSource: \`gmail-new.md\`\n`);
    git('commit', '-q', '-am', 'Import on the branch');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), before);
    git('commit', '-q', '-am', 'Close on the branch');
    git('checkout', '-q', '-');
    git('merge', '-q', '--no-ff', '-m', 'Merge the branch', 'side');
    expect(runImport(state.repo, state.prompts)).toEqual(['gmail-quoted.md']);
    expect(itemHeadings(state.repo)).toContain('10. gmail-quoted.md');
  });

  it('numbers above an item a merge resolution alone brought in, and above the number a committed highest-number comment reserves', () => {
    const git = gitIn(state.repo);
    const before = fs.readFileSync(path.join(state.repo, 'ROADMAP.md'), 'utf8');
    git('checkout', '-q', '-b', 'side');
    git('commit', '-q', '--allow-empty', '-m', 'Work on the branch');
    git('checkout', '-q', '-');
    git('merge', '-q', '--no-ff', '--no-commit', 'side');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), `${before}\n## 11. Brought in by the merge\n\nBody.\n`);
    git('add', 'ROADMAP.md');
    git('commit', '-q', '-m', 'Merge the branch');
    expect(highestNumberInRoadmapHistory(state.repo)).toBe(11);
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), `<!-- highest item number: 20 -->\n\n${before}`);
    git('commit', '-q', '-am', 'Reserve up to 20');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), before);
    git('commit', '-q', '-am', 'Drop the comment');
    expect(highestNumberInRoadmapHistory(state.repo)).toBe(20);
  });

  it('counts a number a fenced example in a past ROADMAP.md shows, as the roadmap as it stands does, so a number is skipped rather than reused', () => {
    const git = gitIn(state.repo);
    const before = fs.readFileSync(path.join(state.repo, 'ROADMAP.md'), 'utf8');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), `${before}\n## 5. Example\n\n\`\`\`markdown\n<!-- highest item number: 100 -->\n\n## 99. Shown\n\`\`\`\n`);
    git('commit', '-q', '-am', 'Show an example');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), before);
    git('commit', '-q', '-am', 'Drop the example');
    expect(highestNumberInRoadmapHistory(state.repo)).toBe(100);
  });

  it('counts a reservation in a past ROADMAP.md that opens with a byte-order mark', () => {
    const git = gitIn(state.repo);
    const before = fs.readFileSync(path.join(state.repo, 'ROADMAP.md'), 'utf8');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), `﻿<!-- highest item number: 30 -->\n\n${before}`);
    git('commit', '-q', '-am', 'Reserve up to 30 after a mark');
    fs.writeFileSync(path.join(state.repo, 'ROADMAP.md'), before);
    git('commit', '-q', '-am', 'Drop the reservation');
    expect(highestNumberInRoadmapHistory(state.repo)).toBe(30);
  });

  it('reads the history of the repository it is given even when GIT_DIR names another', () => {
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(os.tmpdir(), 'no-such-repository.git');
    try {
      expect(runImport(state.repo, state.prompts)).toEqual(['gmail-new.md', 'gmail-quoted.md']);
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });
});

describe('prompts named by a commit on main', () => {
  let repo: string;

  // main holds a commit carrying the Prompt: token for gmail-landed.md, one naming gmail-prose.md
  // only in its prose, one whose marker is OtherPrompt: for gmail-other.md, one naming
  // gmail-task.md+followup.md and gmail-task.md followup.md, longer names that begin with
  // gmail-task.md, one naming gmail-follow up.md, a name holding a space, and one naming
  // gmail-mid.md before the end of its message. A branch off main
  // carries the token for gmail-branch.md, and a tag named main points at that branch's commit.
  beforeAll(() => {
    repo = fixtureRepo('import-prompts-named-');
    const git = gitIn(repo);
    git('checkout', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'Carry out the landed prompt. Prompt: gmail-landed.md');
    git('commit', '-q', '--allow-empty', '-m', 'Mention gmail-prose.md while doing other work');
    git('commit', '-q', '--allow-empty', '-m', 'Unrelated marker. OtherPrompt: gmail-other.md');
    git('commit', '-q', '--allow-empty', '-m', 'Carry out the follow-up. Prompt: gmail-task.md+followup.md');
    git('commit', '-q', '--allow-empty', '-m', 'Carry out the spaced prompt. Prompt: gmail-follow up.md');
    git('commit', '-q', '--allow-empty', '-m', 'Carry out the spaced follow-up. Prompt: gmail-task.md followup.md');
    git('commit', '-q', '--allow-empty', '-m', 'Prompt: gmail-mid.md is named before the end of this message');
    git('checkout', '-q', '-b', 'side');
    git('commit', '-q', '--allow-empty', '-m', 'Work not yet on main. Prompt: gmail-branch.md');
    git('tag', 'main');
    git('checkout', '-q', 'main');
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('finds a prompt a commit on main names with the Prompt: token, and not one named only in prose or only on another branch', () => {
    expect(namedByCommitOnMain(repo, 'gmail-landed.md')).toBe(true);
    expect(namedByCommitOnMain(repo, 'gmail-prose.md')).toBe(false);
    expect(namedByCommitOnMain(repo, 'gmail-branch.md')).toBe(false);
  });

  it('reads only a standalone Prompt: marker that ends the message with the whole file name', () => {
    expect(namedByCommitOnMain(repo, 'gmail-other.md')).toBe(false);
    expect(namedByCommitOnMain(repo, 'gmail-task.md')).toBe(false);
    expect(namedByCommitOnMain(repo, 'gmail-task.md+followup.md')).toBe(true);
    expect(namedByCommitOnMain(repo, 'gmail-follow up.md')).toBe(true);
    expect(namedByCommitOnMain(repo, 'gmail-task.md followup.md')).toBe(true);
    expect(namedByCommitOnMain(repo, 'gmail-mid.md')).toBe(false);
  });
});

describe('runImport in a repository', () => {
  // main holds the roadmap and then a commit carrying the Prompt: token for gmail-landed.md.
  const state = repoAndPrompts(() => {
    const repo = roadmapRepo('import-prompts-run-', ROADMAP, { commits: ['Carry out the landed prompt. Prompt: gmail-landed.md'] });
    const prompts = fs.mkdtempSync(path.join(os.tmpdir(), 'import-prompts-'));
    fs.writeFileSync(path.join(prompts, 'gmail-landed.md'), '# Landed directly\n\nBody.\n');
    fs.writeFileSync(path.join(prompts, 'gmail-new.md'), '# New item\n\nBody.\n');
    return { repo, prompts };
  });

  it('writes the new prompt to the roadmap and leaves out the one a commit on main names, adding nothing on a second run', () => {
    expect(runImport(state.repo, state.prompts)).toEqual(['gmail-new.md']);
    expect(itemHeadings(state.repo)).toEqual(['7. Script to import prompts', '12. Another item', '13. New item']);
    expect(runImport(state.repo, state.prompts)).toEqual([]);
    expect(itemHeadings(state.repo)).toEqual(['7. Script to import prompts', '12. Another item', '13. New item']);
  });
});
