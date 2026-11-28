import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// npm run --silent help:fields, run as documented on a build made here, since npm run verify runs
// the tests before it builds, and observed through its exit status and output alone. A PATH
// directory holds a gmail-get-message, a gmail-batch-fetch-window and a gmail-mcp that each answer
// --help with a decoy Result fields section and exit 0: the values the cases expect come from the
// build, so a script that read a command's help from PATH would print the decoy and exit 0, and
// one that read gmail-mcp's would print it rather than refuse. The cases show the refusal, not
// whether anything was started before it. Where npm is npm.cmd and shebangs are not honoured, npm
// runs through the shell and each command on PATH is a .cmd file that starts node.

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const NPM = windows ? 'npm.cmd' : 'npm';
const PATH_KEY = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
let bin: string | undefined;

// The command and arguments to start command with: on Windows one command line run through the
// shell, as Node warns (DEP0190) on arguments passed beside shell: true; the arguments here hold no
// spaces or shell characters.
const launch = (command: string, args: string[]): [string, string[]] => (windows ? [[command, ...args].join(' '), []] : [command, args]);

// A command named name on bin that runs node with script.
function command(dir: string, name: string, script: string) {
  if (windows) {
    fs.writeFileSync(path.join(dir, `${name}.cmd`), `@"${process.execPath}" "${script}" %*\r\n`);
    return;
  }
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  fs.chmodSync(path.join(dir, name), 0o755);
}

beforeAll(() => {
  execFileSync(...launch(NPM, ['run', '--silent', 'build']), { cwd: root, stdio: 'pipe', shell: windows });
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'help-fields-'));
  const decoy = path.join(bin, 'decoy-help.mjs');
  fs.writeFileSync(decoy, "process.stdout.write('Usage: decoy\\n\\nResult fields:\\n  served (boolean): Always: true.\\n\\n');\n");
  for (const name of ['gmail-get-message', 'gmail-batch-fetch-window', 'gmail-mcp']) command(bin, name, decoy);
}, 300_000);

afterAll(() => {
  if (bin !== undefined) fs.rmSync(bin, { recursive: true, force: true });
});

function helpFields(...args: string[]) {
  const env = { ...process.env, [PATH_KEY]: `${bin}${path.delimiter}${process.env[PATH_KEY] ?? ''}` };
  const run = spawnSync(...launch(NPM, ['run', '--silent', 'help:fields', '--', ...args]), { cwd: root, env, encoding: 'utf8', shell: windows });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe('npm run --silent help:fields', { timeout: 60_000 }, () => {
  it("prints a field's type and its whole meaning, the meaning's wrapped lines joined", () => {
    const run = helpFields('gmail-get-message', 'attachments[].id');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      'Result fields': {
        type: 'string',
        meaning: 'Only for a part Gmail delivers by attachment ID: that ID, as gmail-download-attachment and gmail-get-attachment-text take it.',
      },
    });
  });

  it('fails naming each section it read when no section has the field', () => {
    const run = helpFields('gmail-get-message', 'attachmentId');
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('"Result fields"');
    expect(run.stderr).toContain('"Result fields of --auth"');
  });

  it('gives the field from every section that has it', () => {
    const run = helpFields('gmail-batch-fetch-window', 'messages[].id');
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      'Result fields of manifest.json': { type: 'string', meaning: "Always: the message file's id." },
      'Result fields of window-metadata.json': { type: 'string', meaning: "Always: the message file's id." },
    });
  });

  it('prints every section with its fields when no field is given', () => {
    const run = helpFields('gmail-batch-fetch-window');
    expect(run.status).toBe(0);
    const sections = JSON.parse(run.stdout);
    expect(Object.keys(sections).sort()).toEqual([
      'Result fields',
      'Result fields of --auth',
      'Result fields of manifest.json',
      'Result fields of messages/.batch-fetch-window',
      'Result fields of messages/NNN.json',
      'Result fields of window-metadata.json',
    ].sort());
    expect(sections['Result fields of messages/.batch-fetch-window']).toEqual({
      tool: { type: 'string', meaning: 'Always: batch_fetch_window. The file marks messages/ as written by this command, so a later run may delete and recreate it.' },
    });
  });

  it('refuses a name that is not one of the Gmail CLIs, and a call without a command', () => {
    const refused = helpFields('gmail-mcp');
    expect(refused.status).toBe(2);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain('gmail-mcp');
    const bare = helpFields();
    expect(bare.status).toBe(2);
    expect(bare.stdout).toBe('');
  });
});
