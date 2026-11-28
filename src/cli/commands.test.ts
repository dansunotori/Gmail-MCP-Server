import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { gmail_v1 } from 'googleapis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { EXTRACTION_TIMEOUT_MS } from '../attachment-text/extract.js';
import { committedFixture as fixtureFile, numberedLines } from '../attachment-text/test-fixtures.js';
import { CredentialsError } from '../auth.js';
import { GmailRequestError } from '../gmail-sync.js';
import { headerList, httpError } from '../gmail-test-fakes.js';
import {
  COMMANDS,
  batchFetchWindowCommand,
  batchGetIndexMetadataCommand,
  createDraftCommand,
  downloadAttachmentCommand,
  downloadEmailCommand,
  getAttachmentTextCommand,
  getFilterCommand,
  getInboxWithThreadsCommand,
  getMessageCommand,
  getProfileCommand,
  getThreadCommand,
  listAddedHistoryCommand,
  listFiltersCommand,
  listInboxThreadsCommand,
  listLabelsCommand,
  listMessageIdsCommand,
  searchCommand,
  type CliDeps,
} from './commands.js';
import { HELP_WIDTH, ScopeError, UsageError, mapErrorToExitCode, parseCliArgs, runCli } from './common.js';

const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');

const message = {
  id: 'm1',
  threadId: 't1',
  labelIds: ['INBOX'],
  payload: {
    mimeType: 'multipart/mixed',
    headers: headerList({
      Subject: 'Invoice',
      From: 'Billing <billing@example.com>',
      To: 'me@example.com',
      Cc: 'boss@example.com',
      Bcc: 'hidden@example.com',
      Date: 'Mon, 07 Sep 2026 14:00:00 +0000',
    }),
    parts: [
      { mimeType: 'text/plain', body: { data: b64('Plain body') } },
      { mimeType: 'text/html', body: { data: b64('<style>p{}</style><p>See <a href="https://x.test">this</a></p>') } },
      { mimeType: 'application/pdf', filename: 'invoice.pdf', body: { attachmentId: 'att-1', size: 14 } },
    ],
  },
};

function fakeGmail() {
  const list = vi.fn(async (params: { q: string; pageToken?: string }) => {
    if (params.q === 'from:billing@example.com') return { data: { messages: [{ id: 'm1' }] } };
    return { data: {} };
  });
  const get = vi.fn(async ({ id }: { id: string }) => {
    if (id !== 'm1') throw httpError(404);
    return { data: message };
  });
  const attachmentsGet = vi.fn(async () => ({ data: { data: Buffer.from('%PDF-1.7 bytes').toString('base64url') } }));
  const getProfile = vi.fn(async () => ({ data: { emailAddress: 'me@example.com' } }));
  return {
    gmail: { users: { getProfile, messages: { list, get, attachments: { get: attachmentsGet } } } } as unknown as gmail_v1.Gmail,
    list,
    get,
    attachmentsGet,
  };
}

function harness(gmail: gmail_v1.Gmail = fakeGmail().gmail, auth: unknown = {}) {
  const out: string[] = [];
  const deps: CliDeps = {
    gmail: vi.fn(() => gmail),
    oauth: vi.fn(() => auth as ReturnType<CliDeps['oauth']>),
    signIn: vi.fn(async () => ({ scopes: ['gmail.readonly'] })),
    write: vi.fn(async (text: string) => { out.push(text); }),
  };
  return { deps, out, json: () => JSON.parse(out.join('')) };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-cli-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('common', () => {
  it('maps errors to exit codes: usage 2, credentials and auth 3, rate limit 4, not found 5, else 1', () => {
    expect(mapErrorToExitCode(new UsageError('x'))).toBe(2);
    expect(mapErrorToExitCode(new z.ZodError([]))).toBe(2);
    expect(mapErrorToExitCode(new CredentialsError('missing-credentials', 'x'))).toBe(3);
    expect(mapErrorToExitCode(new CredentialsError('invalid-credentials', 'x'))).toBe(3);
    expect(mapErrorToExitCode(httpError(401))).toBe(3);
    expect(mapErrorToExitCode(httpError(403, 'insufficientPermissions'))).toBe(3);
    expect(mapErrorToExitCode(httpError(403, 'quotaExceeded'))).toBe(4);
    expect(mapErrorToExitCode(httpError(429))).toBe(4);
    expect(mapErrorToExitCode(new GmailRequestError('gone', { status: 404 }))).toBe(5);
    expect(mapErrorToExitCode(httpError(500))).toBe(1);
    expect(mapErrorToExitCode(new Error('boom'))).toBe(1);
  });

  it('rejects an unknown flag and a missing flag value as usage errors', () => {
    const options = { name: { type: 'string' as const } };
    expect(() => parseCliArgs(['--nope'], options)).toThrow(UsageError);
    expect(() => parseCliArgs(['--name'], options)).toThrow(UsageError);
  });

  it('keeps every help line within the help width, except examples, which stay one command each', () => {
    for (const command of COMMANDS) {
      const long = command.help().split('\n')
        .filter(line => !line.startsWith(`  ${command.name} `) && line.length > HELP_WIDTH);
      expect(long, command.name).toEqual([]);
    }
  });

  it('documents every flag of every command with an example that uses it', () => {
    for (const command of COMMANDS) {
      const lines = command.help().split('\n');
      for (const [flag, spec] of Object.entries(command.flags)) {
        const example = lines.find(line => line.trim().startsWith(`${command.name} `) && line.includes(`--${flag}`));
        expect(example, `${command.name} --${flag}`).toBeDefined();
        if (spec.short) expect(command.help()).toContain(`-${spec.short}, --${flag}`);
      }
    }
  });
});

describe('every command', () => {
  it.each(COMMANDS.map(command => [command.name, command.run] as const))(
    '%s prints help for --help and -h without touching Gmail', async (name, run) => {
      for (const flag of ['--help', '-h']) {
        const { deps, out } = harness();
        await run([flag], deps);
        expect(out.join('')).toContain(`Usage: ${name}`);
        expect(deps.gmail).not.toHaveBeenCalled();
        expect(deps.oauth).not.toHaveBeenCalled();
      }
    },
  );

  it.each(COMMANDS.map(command => [command.name, command.run] as const))(
    '%s signs in with --auth, prints JSON and needs no other argument', async (_name, run) => {
      const { deps, json } = harness();
      await run(['--auth'], deps);
      expect(deps.signIn).toHaveBeenCalledTimes(1);
      expect(deps.gmail).not.toHaveBeenCalled();
      expect(deps.oauth).not.toHaveBeenCalled();
      expect(json()).toEqual({ authenticated: true, scopes: ['gmail.readonly'] });
    },
  );
});

describe('--output never overwrites a file the command writes or relies on', () => {
  const WATERMARK = '2026-09-07T12:00:00Z';
  const saved = process.env.GMAIL_CREDENTIALS_PATH;
  afterEach(() => {
    if (saved === undefined) delete process.env.GMAIL_CREDENTIALS_PATH;
    else process.env.GMAIL_CREDENTIALS_PATH = saved;
  });

  // Saved credentials at file, by default credentials.json in the test directory; the tests
  // check that they still read "keep".
  const saveCredentials = (file = path.join(dir, 'credentials.json')) => {
    fs.writeFileSync(file, 'keep');
    process.env.GMAIL_CREDENTIALS_PATH = file;
    return file;
  };

  // Each command line is refused for writing over the saved credentials, before it signs in,
  // calls Gmail or prints anything.
  const expectCredentialsRefused = async (argvs: string[][]) => {
    for (const argv of argvs) {
      const { deps, out } = harness();
      const run = argv[0] === 'm1' ? getMessageCommand : searchCommand;
      await expect(run(argv, deps)).rejects.toThrow(/would overwrite the saved credentials/);
      expect(deps.signIn).not.toHaveBeenCalled();
      expect(deps.gmail).not.toHaveBeenCalled();
      expect(out).toEqual([]);
    }
  };

  // gmail-batch-fetch-window into outputDir refuses --output link as a usage error before it calls Gmail.
  const expectBatchOutputRefused = async (outputDir: string, link: string, name: string) => {
    const { deps } = harness();
    const failed = await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', outputDir, '-o', link], deps).catch(error => error);
    expect(failed, name).toBeInstanceOf(UsageError);
    expect(deps.gmail).not.toHaveBeenCalled();
  };

  it('refuses the saved credentials file for every command, including --auth, before signing in or calling Gmail', async () => {
    const credentials = saveCredentials();
    await expectCredentialsRefused([
      ['--auth', '-o', credentials],
      ['in:inbox', '-o', credentials],
      ['m1', '--output', credentials],
    ]);
    expect(fs.readFileSync(credentials, 'utf8')).toBe('keep');
  });

  it('refuses the OAuth keys file in the current directory, including with --auth', async () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      for (const argv of [['--auth', '-o', 'gcp-oauth.keys.json'], ['in:inbox', '-o', './gcp-oauth.keys.json']]) {
        const { deps } = harness();
        await expect(searchCommand(argv, deps)).rejects.toThrow(/OAuth keys file in the current directory/);
        expect(deps.signIn).not.toHaveBeenCalled();
        expect(deps.gmail).not.toHaveBeenCalled();
      }
    } finally {
      process.chdir(cwd);
    }
    expect(fs.existsSync(path.join(dir, 'gcp-oauth.keys.json'))).toBe(false);
  });

  it('refuses a dangling symlink that points at a batch output not yet written', async () => {
    const outputDir = path.join(dir, 'window');
    for (const [name, reserved] of [
      ['to-manifest', path.join(outputDir, 'manifest.json')],
      ['to-metadata', path.join(outputDir, 'window-metadata.json')],
      ['to-message', path.join(outputDir, 'messages', '001.json')],
    ]) {
      const link = path.join(dir, name);
      fs.symlinkSync(reserved, link);
      await expectBatchOutputRefused(outputDir, link, name);
    }
  });

  it('reports a symlink loop in --output as a usage error', async () => {
    fs.symlinkSync(path.join(dir, 'b'), path.join(dir, 'a'));
    fs.symlinkSync(path.join(dir, 'a'), path.join(dir, 'b'));
    const { deps } = harness();
    await expect(searchCommand(['in:inbox', '-o', path.join(dir, 'a')], deps)).rejects.toThrow(/too many symbolic links/);
    expect(deps.gmail).not.toHaveBeenCalled();
  });

  it('follows a symlink before a later .. as the OS does, so link/../credentials.json is refused', async () => {
    const config = path.join(dir, 'config');
    fs.mkdirSync(path.join(config, 'subdir'), { recursive: true });
    const credentials = saveCredentials(path.join(config, 'credentials.json'));
    const alias = path.join(dir, 'alias');
    fs.symlinkSync(path.join(config, 'subdir'), alias);
    // Lexically this is <dir>/credentials.json; the OS writes <dir>/config/credentials.json.
    const output = alias + path.sep + '..' + path.sep + 'credentials.json';
    await expectCredentialsRefused([['--auth', '-o', output], ['in:inbox', '-o', output]]);
    expect(fs.readFileSync(credentials, 'utf8')).toBe('keep');
  });

  it('writes --output to the file the guard checked when a symlink and .. take it away from a reserved name', async () => {
    const outputDir = path.join(dir, 'window');
    const inner = path.join(dir, 'other', 'inner');
    fs.mkdirSync(outputDir);
    fs.mkdirSync(inner, { recursive: true });
    fs.symlinkSync(inner, path.join(outputDir, 'sub'));
    // Lexically this is the manifest; the OS writes <dir>/other/manifest.json.
    const output = path.join(outputDir, 'sub') + path.sep + '..' + path.sep + 'manifest.json';
    const { deps, out } = harness();
    await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', outputDir, '--no-cross-check', '-o', output], deps);
    expect(out).toEqual([]);
    const written = fs.readFileSync(path.join(dir, 'other', 'manifest.json'), 'utf8');
    expect(JSON.parse(written).status).toBe('ok');
    expect(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8')).not.toBe(written);
  });

  it.runIf(process.platform === 'darwin' || process.platform === 'win32')(
    'refuses a reserved file spelt with different capitals, which a case-insensitive disk treats as the same file', async () => {
      const credentials = saveCredentials();
      const { deps } = harness();
      await expect(searchCommand(['in:inbox', '-o', path.join(dir, 'CREDENTIALS.JSON')], deps))
        .rejects.toThrow(/would overwrite the saved credentials/);
      expect(fs.readFileSync(credentials, 'utf8')).toBe('keep');
    },
  );

  it('refuses a hard link to a reserved file, which names the same file under another path', async () => {
    const credentials = saveCredentials();
    const credentialsLink = path.join(dir, 'innocent.json');
    fs.linkSync(credentials, credentialsLink);
    await expectCredentialsRefused([['--auth', '-o', credentialsLink], ['in:inbox', '-o', credentialsLink]]);
    expect(fs.readFileSync(credentials, 'utf8')).toBe('keep');

    const outputDir = path.join(dir, 'window');
    fs.mkdirSync(path.join(outputDir, 'messages', 'nested'), { recursive: true });
    for (const [name, reserved] of [
      ['manifest', path.join(outputDir, 'manifest.json')],
      ['message', path.join(outputDir, 'messages', 'nested', '001.json')],
    ]) {
      fs.writeFileSync(reserved, 'keep');
      const link = path.join(dir, `${name}-link.json`);
      fs.linkSync(reserved, link);
      await expectBatchOutputRefused(outputDir, link, name);
    }
  });

  it('refuses a hard link to an existing attachment before the attachment is rewritten', async () => {
    const saveDir = path.join(dir, 'saved');
    fs.mkdirSync(saveDir);
    const attachment = path.join(saveDir, 'invoice.pdf');
    fs.writeFileSync(attachment, 'old');
    const link = path.join(dir, 'result.json');
    fs.linkSync(attachment, link);
    const { deps, out } = harness();
    await expect(downloadAttachmentCommand(['m1', 'att-1', '--save-path', saveDir, '-o', link], deps))
      .rejects.toThrow(/would overwrite the downloaded attachment/);
    expect(fs.readFileSync(attachment, 'utf8')).toBe('old');
    expect(out).toEqual([]);
  });

  it('refuses a symlinked manifest by the link location as well as its target', async () => {
    const outputDir = path.join(dir, 'window');
    fs.mkdirSync(outputDir);
    fs.symlinkSync(path.join(dir, 'elsewhere.json'), path.join(outputDir, 'manifest.json'));
    const { deps } = harness();
    for (const output of [path.join(outputDir, 'manifest.json'), path.join(dir, 'elsewhere.json')]) {
      const failed = await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', outputDir, '-o', output], deps).catch(error => error);
      expect(failed, output).toBeInstanceOf(UsageError);
    }
    expect(deps.gmail).not.toHaveBeenCalled();
  });

  it('refuses a dangling symlink to the attachment before the attachment is written', async () => {
    const saveDir = path.join(dir, 'saved');
    const link = path.join(dir, 'result.json');
    fs.symlinkSync(path.join(saveDir, 'invoice.pdf'), link);
    const { deps, out } = harness();
    await expect(downloadAttachmentCommand(['m1', 'att-1', '--save-path', saveDir, '-o', link], deps))
      .rejects.toThrow(/would overwrite the downloaded attachment/);
    expect(fs.existsSync(path.join(saveDir, 'invoice.pdf'))).toBe(false);
    expect(out).toEqual([]);
  });

  it('refuses the batch outputs, however the path is spelt, before calling Gmail', async () => {
    const outputDir = path.join(dir, 'window');
    fs.mkdirSync(outputDir);
    const alias = path.join(dir, 'alias');
    fs.symlinkSync(outputDir, alias);
    for (const output of [
      path.join(outputDir, 'manifest.json'),
      path.join(outputDir, 'window-metadata.json'),
      path.join(outputDir, 'messages', '001.json'),
      path.join(outputDir, 'messages'),
      outputDir,
      path.join(alias, 'manifest.json'),
      path.join(outputDir, 'sub', '..', 'manifest.json'),
    ]) {
      const { deps } = harness();
      const failed = await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', outputDir, '-o', output], deps).catch(error => error);
      expect(failed, output).toBeInstanceOf(UsageError);
      expect(deps.gmail).not.toHaveBeenCalled();
    }
  });

  it('allows a batch --output beside the reserved files', async () => {
    const outputDir = path.join(dir, 'window');
    const result = path.join(outputDir, 'result.json');
    const { deps, out } = harness();
    fs.mkdirSync(outputDir);
    await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', outputDir, '--no-cross-check', '-o', result], deps);
    expect(out).toEqual([]);
    expect(JSON.parse(fs.readFileSync(result, 'utf8')).status).toBe('ok');
    expect(fs.existsSync(path.join(outputDir, 'manifest.json'))).toBe(true);
  });

  it('refuses the attachment path given by --filename before calling Gmail', async () => {
    const { deps } = harness();
    await expect(downloadAttachmentCommand(
      ['m1', 'att-1', '--save-path', dir, '--filename', 'copy.pdf', '-o', path.join(dir, 'copy.pdf')], deps,
    )).rejects.toThrow(/would overwrite the downloaded attachment/);
    expect(deps.gmail).not.toHaveBeenCalled();
  });

  it("refuses the attachment's own filename before the attachment is written", async () => {
    const { deps, out } = harness();
    await expect(downloadAttachmentCommand(
      ['m1', 'att-1', '--save-path', dir, '-o', path.join(dir, 'invoice.pdf')], deps,
    )).rejects.toThrow(UsageError);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(out).toEqual([]);
  });
});

describe('gmail-search', () => {
  it('prints {query, count, messages} with ids exactly as Gmail returns them', async () => {
    const { deps, out, json } = harness();
    await searchCommand(['from:billing@example.com'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('search_emails');
    expect(json()).toEqual({
      query: 'from:billing@example.com',
      count: 1,
      messages: [{ id: 'm1', subject: 'Invoice', from: 'Billing <billing@example.com>', date: 'Mon, 07 Sep 2026 14:00:00 +0000' }],
    });
    expect(out).toHaveLength(1);
  });

  it('passes --max-results to the tool, which otherwise defaults to 10', async () => {
    const fake = fakeGmail();
    await searchCommand(['in:inbox'], harness(fake.gmail).deps);
    expect(fake.list).toHaveBeenLastCalledWith({ userId: 'me', q: 'in:inbox', maxResults: 10 });
    await searchCommand(['in:inbox', '--max-results', '25'], harness(fake.gmail).deps);
    expect(fake.list).toHaveBeenLastCalledWith({ userId: 'me', q: 'in:inbox', maxResults: 25 });
  });

  it('writes the JSON to -o instead of stdout', async () => {
    const { deps, out } = harness();
    const file = path.join(dir, 'result.json');
    await searchCommand(['from:billing@example.com', '-o', file], deps);
    expect(out).toEqual([]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).count).toBe(1);
  });

  it('rejects a missing or extra query and a non-positive --max-results as usage errors', async () => {
    const { deps, out } = harness();
    await expect(searchCommand([], deps)).rejects.toThrow(UsageError);
    await expect(searchCommand(['a', 'b'], deps)).rejects.toThrow(UsageError);
    await expect(searchCommand(['a', '--max-results', '0'], deps)).rejects.toThrow(UsageError);
    await expect(searchCommand(['a', '--max-results', 'ten'], deps)).rejects.toThrow(UsageError);
    expect(out).toEqual([]);
  });
});

describe('gmail-get-message', () => {
  // A Gmail whose messages.get returns data.
  const gmailReturning = (data: unknown) => ({ users: { messages: { get: async () => ({ data }) } } }) as unknown as gmail_v1.Gmail;

  // The message with a plain part that only stands in for the HTML part.
  const stubbed = { ...message, payload: { ...message.payload, parts: [
    { mimeType: 'text/plain', body: { data: b64('Plain text version not available.') } },
    { mimeType: 'text/html', body: { data: b64('<p>Real <b>content</b></p>') } },
  ] } };

  it('prints the message fields with the plain-text body by default', async () => {
    const { deps, json } = harness();
    await getMessageCommand(['m1'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('read_email');
    expect(json()).toEqual({
      id: 'm1',
      threadId: 't1',
      subject: 'Invoice',
      from: 'Billing <billing@example.com>',
      to: 'me@example.com',
      cc: 'boss@example.com',
      date: 'Mon, 07 Sep 2026 14:00:00 +0000',
      messageIdHeader: null,
      labels: ['INBOX'],
      body: 'Plain body',
      bodySource: 'text',
      htmlBody: '<style>p{}</style><p>See <a href="https://x.test">this</a></p>',
      alternatives: [],
      attachments: [{ id: 'att-1', filename: 'invoice.pdf', mimeType: 'application/pdf', size: 14 }],
    });
  });

  it('prints each multipart/alternative node with its plain and HTML text, whatever the format', async () => {
    const paired = { ...message, payload: {
      partId: '',
      mimeType: 'multipart/mixed',
      headers: message.payload.headers,
      parts: [
        {
          partId: '0',
          mimeType: 'multipart/alternative',
          parts: [
            { partId: '0.0', mimeType: 'text/plain', body: { data: b64('Stale reminder') } },
            { partId: '0.1', mimeType: 'text/html', body: { data: b64('<p>Real content</p>') } },
          ],
        },
        { partId: '1', mimeType: 'text/html', body: { data: b64('<p>Forwarded</p>') } },
      ],
    } };
    const gmail = gmailReturning(paired);
    for (const format of ['text', 'markdown']) {
      const { deps, json } = harness(gmail);
      await getMessageCommand(['m1', '--format', format], deps);
      expect(json().alternatives, format).toEqual([{ partId: '0', plain: 'Stale reminder', html: '<p>Real content</p>' }]);
    }
  });

  it('prints htmlBody null for a text-only message, whatever the format', async () => {
    const textOnly = { ...message, payload: { mimeType: 'text/plain', body: { data: b64('Just text') } } };
    const gmail = gmailReturning(textOnly);
    for (const format of ['text', 'markdown']) {
      const { deps, json } = harness(gmail);
      await getMessageCommand(['m1', '--format', format], deps);
      expect(json()).toHaveProperty('htmlBody', null);
      expect(json()).not.toHaveProperty('htmlBodyError');
    }
  });

  it('prints htmlBody null and htmlBodyError when the HTML part cannot be fetched', async () => {
    const deferred = { ...message, payload: { ...message.payload, parts: [
      { mimeType: 'text/plain', body: { data: b64('Plain body') } },
      { mimeType: 'text/html', body: { attachmentId: 'html-1' } },
    ] } };
    const attachmentsGet = async () => { throw Object.assign(new Error('gone'), { response: { status: 404 } }); };
    const gmail = { users: { messages: { get: async () => ({ data: deferred }), attachments: { get: attachmentsGet } } } } as unknown as gmail_v1.Gmail;
    const { deps, json } = harness(gmail);
    await getMessageCommand(['m1'], deps);
    expect(json()).toMatchObject({ body: 'Plain body', bodySource: 'text', htmlBody: null, htmlBodyError: 'body-part-fetch: 404' });
    expect(json()).not.toHaveProperty('plainBodyError');
  });

  it('prints plainBodyError when the plain part cannot be fetched', async () => {
    const deferred = { ...message, payload: { ...message.payload, parts: [
      { mimeType: 'text/plain', body: { attachmentId: 'plain-1' } },
      { mimeType: 'text/html', body: { data: b64('<p>Here</p>') } },
    ] } };
    const attachmentsGet = async () => { throw Object.assign(new Error('gone'), { response: { status: 404 } }); };
    const gmail = { users: { messages: { get: async () => ({ data: deferred }), attachments: { get: attachmentsGet } } } } as unknown as gmail_v1.Gmail;
    const { deps, json } = harness(gmail);
    await getMessageCommand(['m1'], deps);
    expect(json()).toMatchObject({ htmlBody: '<p>Here</p>', plainBodyError: 'body-part-fetch: 404' });
  });

  it('prints the converted HTML part and bodySource html-over-stub when the plain part is a stub', async () => {
    const { deps, json } = harness(gmailReturning(stubbed));
    await getMessageCommand(['m1'], deps);
    expect(json()).toMatchObject({ body: 'Real content', bodySource: 'html-over-stub' });
  });

  it('prints the Message-ID header as messageIdHeader, null when the message has none', async () => {
    const withHeader = { ...message, payload: { ...message.payload, headers: [...message.payload.headers, { name: 'Message-ID', value: '<inv.1@example.com>' }] } };
    const gmail = gmailReturning(withHeader);
    const first = harness(gmail);
    await getMessageCommand(['m1'], first.deps);
    expect(first.json().messageIdHeader).toBe('<inv.1@example.com>');

    const second = harness();
    await getMessageCommand(['m1'], second.deps);
    expect(second.json()).toHaveProperty('messageIdHeader', null);
  });

  it('prints calendarMethod and calendarReply for a calendar reply, and neither for other mail', async () => {
    const reply = ['BEGIN:VCALENDAR', 'METHOD:REPLY', 'BEGIN:VEVENT', 'UID:u1', 'ATTENDEE;PARTSTAT=DECLINED:mailto:bob@example.com', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
    const withCalendar = { ...message, payload: { ...message.payload, parts: [...message.payload.parts, { mimeType: 'text/calendar', body: { data: b64(reply) } }] } };
    const gmail = gmailReturning(withCalendar);
    const calendar = harness(gmail);
    await getMessageCommand(['m1'], calendar.deps);
    expect(calendar.json()).toMatchObject({ calendarMethod: 'REPLY', calendarReply: { attendee: 'bob@example.com', partstat: 'DECLINED' } });

    const plain = harness();
    await getMessageCommand(['m1'], plain.deps);
    expect(plain.json()).not.toHaveProperty('calendarMethod');
    expect(plain.json()).not.toHaveProperty('calendarReply');
  });

  it('converts the HTML part to Markdown with --format markdown and says the body came from it, leaving htmlBody raw', async () => {
    const { deps, json } = harness();
    await getMessageCommand(['m1', '--format', 'markdown'], deps);
    expect(json()).toMatchObject({
      body: 'See [this](https://x.test)',
      bodySource: 'html',
      htmlBody: '<style>p{}</style><p>See <a href="https://x.test">this</a></p>',
    });
  });

  it('leaves the HTML title out of the Markdown body', async () => {
    const titled = { ...message, payload: { mimeType: 'text/html', body: { data: b64('<html><head><title>Page title</title></head><body><p>Hi</p></body></html>') } } };
    const { deps, json } = harness(gmailReturning(titled));
    await getMessageCommand(['m1', '--format', 'markdown'], deps);
    expect(json()).toMatchObject({ body: 'Hi', bodySource: 'html' });

    const openHead = { ...message, payload: { mimeType: 'text/html', body: { data: b64('<html><head><title>Invoice</title><p>Please pay £20</p></html>') } } };
    const open = harness(gmailReturning(openHead));
    await getMessageCommand(['m1', '--format', 'markdown'], open.deps);
    expect(open.json()).toMatchObject({ body: 'Please pay £20', bodySource: 'html' });
  });

  it('keeps html-over-stub for markdown when the HTML part is taken over a stub', async () => {
    const { deps, json } = harness(gmailReturning(stubbed));
    await getMessageCommand(['m1', '--format', 'markdown'], deps);
    expect(json()).toMatchObject({ body: 'Real **content**', bodySource: 'html-over-stub' });
  });

  it('falls back to the text body for markdown when the message has no HTML', async () => {
    const textOnly = { ...message, payload: { mimeType: 'text/plain', body: { data: b64('Just *text*') } } };
    const gmail = gmailReturning(textOnly);
    const { deps, json } = harness(gmail);
    await getMessageCommand(['m1', '--format', 'markdown'], deps);
    expect(json()).toMatchObject({ body: 'Just *text*', bodySource: 'text' });
  });

  it('rejects an unknown format and fails with nothing on stdout when the message is missing', async () => {
    const { deps, out } = harness();
    await expect(getMessageCommand(['m1', '--format', 'html'], deps)).rejects.toThrow(UsageError);
    const missing = getMessageCommand(['nope'], deps);
    await expect(missing).rejects.toMatchObject({ response: { status: 404 } });
    expect(mapErrorToExitCode(await missing.catch(error => error))).toBe(5);
    expect(out).toEqual([]);
  });
});

describe('runCli error line', () => {
  let stderr: string[];
  beforeEach(() => {
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints one line naming the action, the reason and the status, and keeps the exit code and empty stdout', async () => {
    const gmail = {
      users: { messages: { get: async () => {
        throw Object.assign(new Error('Requested entity was not found.'), {
          code: 404,
          errors: [{ message: 'Requested entity was not found.', domain: 'global', reason: 'notFound' }],
          response: { status: 404, data: { error: { code: 404, errors: [{ reason: 'notFound' }] } } },
        });
      } } },
    } as unknown as gmail_v1.Gmail;
    const { deps, out } = harness(gmail);
    const code = await runCli('gmail-get-message', getMessageCommand, ['nope'], deps);
    expect(code).toBe(5);
    expect(out).toEqual([]);
    expect(stderr).toEqual(['Failed to get message: Requested entity was not found. (code notFound, HTTP 404)\n']);
  });

  it('puts the help hint for a usage error on the same line', async () => {
    const { deps, out } = harness();
    const code = await runCli('gmail-search', searchCommand, [], deps);
    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(stderr).toEqual(["Failed to search messages: missing <gmail query>; run 'gmail-search --help' for usage\n"]);
  });

  it('reports a refused scope in the same form, with exit code 3', async () => {
    const { deps } = harness();
    vi.mocked(deps.gmail).mockImplementation((toolName: string) => {
      throw new ScopeError(toolName);
    });
    const code = await runCli('gmail-search', searchCommand, ['in:inbox'], deps);
    expect(code).toBe(3);
    expect(stderr).toEqual([
      'Failed to search messages: Tool "search_emails" is not available. You may need to re-authenticate with additional scopes.\n',
    ]);
  });
});

describe('gmail-download-attachment', () => {
  it('saves the file and prints {path, size, mimeType}', async () => {
    const { deps, json } = harness();
    await downloadAttachmentCommand(['m1', 'att-1', '--save-path', dir], deps);
    expect(deps.gmail).toHaveBeenCalledWith('download_attachment');
    const saved = path.join(dir, 'invoice.pdf');
    expect(json()).toEqual({ path: saved, size: 14, mimeType: 'application/pdf' });
    expect(fs.readFileSync(saved, 'utf8')).toBe('%PDF-1.7 bytes');
  });

  it('saves under --filename and still reports the MIME type', async () => {
    const { deps, json } = harness();
    await downloadAttachmentCommand(['m1', 'att-1', '--save-path', dir, '--filename', 'copy.pdf'], deps);
    expect(json()).toEqual({ path: path.join(dir, 'copy.pdf'), size: 14, mimeType: 'application/pdf' });
  });

  it('requires both ids and --save-path', async () => {
    const { deps } = harness();
    await expect(downloadAttachmentCommand(['m1', 'att-1'], deps)).rejects.toThrow(UsageError);
    await expect(downloadAttachmentCommand(['m1', '--save-path', dir], deps)).rejects.toThrow(UsageError);
  });

  it('treats a failed download as an error with nothing on stdout', async () => {
    const fake = fakeGmail();
    fake.attachmentsGet.mockResolvedValueOnce({ data: { data: '' } });
    const { deps, out } = harness(fake.gmail);
    await expect(downloadAttachmentCommand(['m1', 'att-1', '--save-path', dir], deps)).rejects.toThrow('No attachment data received');
    expect(out).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

// A saved draft as drafts.get returns it. Its values differ from any input, so a test can
// tell a read-back from an echo.
const savedDraft = {
  id: 'r-draft-1',
  message: {
    id: 'm-draft-1',
    threadId: 't-draft-1',
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'To', value: 'Alice <alice@example.com>, bob@example.com' },
        { name: 'Cc', value: 'carol@example.com' },
        { name: 'Bcc', value: 'dave@example.com' },
        { name: 'Subject', value: 'Saved subject' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: b64('saved body'), size: 10 } },
        { mimeType: 'application/pdf', filename: 'saved.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="saved.pdf"' }], body: { attachmentId: 'a1', size: 4321 } },
        { mimeType: 'image/png', filename: 'logo.png', headers: [{ name: 'Content-Disposition', value: 'inline; filename="logo.png"' }, { name: 'Content-ID', value: '<logo>' }], body: { attachmentId: 'a2', size: 99 } },
        // nodemailer marks an attached message inline without a Content-ID; it is still an attachment.
        { mimeType: 'message/rfc822', filename: 'original.eml', headers: [{ name: 'Content-Disposition', value: 'inline; filename="original.eml"' }], body: { attachmentId: 'a3', size: 777 } },
      ],
    },
  },
};

function draftGmail() {
  const create = vi.fn(async (_params: { requestBody: { message: { raw: string; threadId?: string } } }) => ({ data: { id: 'r-draft-1' } }));
  const get = vi.fn(async (_params: { id: string; format: string }) => ({ data: savedDraft }));
  const send = vi.fn();
  const threadsGet = vi.fn(async () => ({ data: { messages: [
    { payload: { headers: [{ name: 'Message-ID', value: '<first@example.com>' }] } },
    { payload: { headers: [{ name: 'Message-ID', value: '<last@example.com>' }] } },
  ] } }));
  const gmail = { users: {
    drafts: { create, get, send },
    messages: { send },
    threads: { get: threadsGet },
  } } as unknown as gmail_v1.Gmail;
  const raw = () => Buffer.from(create.mock.calls[0][0].requestBody.message.raw, 'base64url').toString('utf8');
  return { gmail, create, get, send, threadsGet, raw };
}

describe('gmail-create-draft', () => {
  const write = (name: string, content: string | Buffer) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  it('creates the draft, never sends, and prints the fields read back from the saved draft', async () => {
    const fake = draftGmail();
    const { deps, json } = harness(fake.gmail);
    const bodyFile = write('body.txt', 'Grüße aus Stroud — £5');
    const attachment = write('report.pdf', '%PDF-1.7 report');
    await createDraftCommand([
      '--to', 'alice@example.com,bob@example.com', '--cc', 'carol@example.com', '--bcc', 'dave@example.com',
      '--subject', 'Quarterly report', '--body-file', bodyFile, '--attachment', attachment,
    ], deps);
    expect(deps.gmail).toHaveBeenCalledWith('draft_email');
    expect(fake.send).not.toHaveBeenCalled();
    expect(fake.get).toHaveBeenCalledWith({ userId: 'me', id: 'r-draft-1', format: 'full' });
    const raw = fake.raw();
    expect(raw).toContain('To: alice@example.com, bob@example.com');
    expect(raw).toContain('Subject: Quarterly report');
    expect(raw).toContain('filename=report.pdf');
    // The body file's UTF-8 bytes, quoted-printable encoded: "Grüße aus Stroud — £5".
    expect(raw).toContain('Gr=C3=BC=C3=9Fe aus Stroud =E2=80=94 =C2=A35');
    expect(json()).toEqual({
      draft_id: 'r-draft-1',
      message_id: 'm-draft-1',
      thread_id: 't-draft-1',
      to: ['alice@example.com', 'bob@example.com'],
      cc: ['carol@example.com'],
      bcc: ['dave@example.com'],
      subject: 'Saved subject',
      attachments: [{ name: 'saved.pdf', size: 4321 }, { name: 'original.eml', size: 777 }],
    });
  });

  it('sends an HTML-only body as text/html, and both bodies as multipart/alternative, when no --mime-type is given', async () => {
    const htmlOnly = draftGmail();
    await createDraftCommand(['--to', 'a@example.com', '--subject', 's', '--html-body', '<p>Hello <b>there</b></p>'], harness(htmlOnly.gmail).deps);
    // The first Content-Type is the message's own: an HTML part alone, not a multipart with an
    // empty plain part.
    expect(/^Content-Type: ([^;\r\n]+)/m.exec(htmlOnly.raw())?.[1]).toBe('text/html');
    expect(htmlOnly.raw()).toContain('<p>Hello <b>there</b></p>');

    const both = draftGmail();
    await createDraftCommand(['--to', 'a@example.com', '--subject', 's', '--body', 'Hello', '--html-body', '<p>Hello</p>'], harness(both.gmail).deps);
    expect(both.raw()).toContain('Content-Type: multipart/alternative');
    expect(both.raw()).toContain('<p>Hello</p>');
  });

  it('takes the tool\'s JSON request from --input, with options overriding its fields', async () => {
    const fake = draftGmail();
    const { deps } = harness(fake.gmail);
    const input = write('request.json', JSON.stringify({ to: ['old@example.com'], subject: 'From input', body: 'Input body', cc: ['keep@example.com'] }));
    await createDraftCommand(['--input', input, '--to', 'new@example.com'], deps);
    const raw = fake.raw();
    expect(raw).toContain('To: new@example.com');
    expect(raw).toContain('Cc: keep@example.com');
    expect(raw).toContain('Subject: From input');
    expect(raw).toContain('Input body');
  });

  it('builds an HTML draft with an inline image from files', async () => {
    const fake = draftGmail();
    const { deps } = harness(fake.gmail);
    const html = write('body.html', '<p>Hello <img src="cid:logo"></p>');
    const image = write('logo.png', Buffer.from('89504e470d0a1a0a', 'hex'));
    await createDraftCommand([
      '--to', 'alice@example.com', '--subject', 'With logo', '--body', 'Hello',
      '--html-body-file', html, '--mime-type', 'multipart/alternative', '--inline-image', `cid=logo,path=${image}`,
    ], deps);
    const raw = fake.raw();
    expect(raw).toContain('Content-ID: <logo>');
    expect(raw).toContain('text/html');
  });

  it('accepts a send-as address with a display name', async () => {
    const fake = draftGmail();
    await createDraftCommand(['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--from', 'Team <team@example.com>'], harness(fake.gmail).deps);
    expect(fake.raw()).toContain('From: Team <team@example.com>');
  });

  it('sets the threading headers from the thread like draft_email', async () => {
    const fake = draftGmail();
    const { deps } = harness(fake.gmail);
    await createDraftCommand(['--to', 'alice@example.com', '--subject', 'Re: x', '--body', 'b', '--thread-id', 't-1'], deps);
    expect(fake.create.mock.calls[0][0].requestBody.message.threadId).toBe('t-1');
    const raw = fake.raw();
    expect(raw).toContain('In-Reply-To: <last@example.com>');
    expect(raw).toContain('References: <first@example.com> <last@example.com>');
  });

  it('exits 2 before calling Gmail for an unknown option, a missing input, an unreadable file or a bad value', async () => {
    const body = write('ok.txt', 'body');
    for (const argv of [
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--send'],
      ['--subject', 's', '--body', 'b'],
      ['--to', 'a@example.com', '--body', 'b'],
      ['--to', 'a@example.com', '--subject', 's'],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--attachment', path.join(dir, 'missing.pdf')],
      ['--to', 'a@example.com', '--subject', 's', '--body-file', path.join(dir, 'missing.txt')],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--body-file', body],
      ['--to', 'not-an-address', '--subject', 's', '--body', 'b'],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--mime-type', 'text/rtf'],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--inline-image', `cid=logo,path=${body}`],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--html-body', '<p>x</p>', '--inline-image', `path=${body}`],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', 'stray'],
      ['--input', path.join(dir, 'missing.json')],
      ['--to', 'a@example.com', '--subject', 's', '--body', 'b', '--from', 'not-an-address'],
      ['--input', write('bad-from.json', JSON.stringify({ to: ['a@example.com'], subject: 's', body: 'b', from: 'Team <not-an-address>' }))],
      ['--to', 'a@example.com', '--subject', 's', '--html-body', '<p>x</p>', '--mime-type', 'text/plain'],
    ]) {
      const { deps, out } = harness(draftGmail().gmail);
      const failed = await createDraftCommand(argv, deps).catch(error => error);
      expect(mapErrorToExitCode(failed), argv.join(' ')).toBe(2);
      expect(deps.gmail, argv.join(' ')).not.toHaveBeenCalled();
      expect(out).toEqual([]);
    }
  });

  it('refuses an unknown --input field with the MCP tool\'s own wording, before calling Gmail', async () => {
    const input = write('typo.json', JSON.stringify({ to: ['a@example.com'], subject: 's', body: 'b', html_body: '<p>x</p>' }));
    const { deps } = harness(draftGmail().gmail);
    const failed = await createDraftCommand(['--input', input], deps).catch(error => error);
    expect(mapErrorToExitCode(failed)).toBe(2);
    expect(failed.issues.map((issue: { message: string }) => issue.message).join('; ')).toContain('Unknown argument: html_body (use htmlBody instead). Accepted arguments: to, subject, body');
    expect(deps.gmail).not.toHaveBeenCalled();
  });

  it('refuses an --output that would overwrite one of its own input files', async () => {
    const body = write('body.txt', 'keep me');
    const { deps } = harness(draftGmail().gmail);
    await expect(createDraftCommand(['--to', 'a@example.com', '--subject', 's', '--body-file', body, '-o', body], deps))
      .rejects.toThrow(/would overwrite the body file/);
    expect(deps.gmail).not.toHaveBeenCalled();
    expect(fs.readFileSync(body, 'utf8')).toBe('keep me');
  });
});

// These tests fork real extraction workers, which take seconds each on a slow CI runner, so they
// get the worker's own limit rather than vitest's five-second default.
// A message holding one attachment, filename of mimeType, whose content is bytes.
const attachmentGmail = (filename: string, mimeType: string, bytes: Buffer) => ({ users: { messages: {
  attachments: { get: vi.fn(async () => ({ data: { data: bytes.toString('base64url') } })) },
  get: vi.fn(async () => ({ data: { payload: { mimeType: 'multipart/mixed', parts: [
    { mimeType, filename, body: { attachmentId: 'refetched', size: bytes.length } },
  ] } } })),
} } }) as unknown as gmail_v1.Gmail;

describe('gmail-get-attachment-text', { timeout: EXTRACTION_TIMEOUT_MS }, () => {
  it('prints {name, format, text, truncated, sheets}', async () => {
    const workbook = fixtureFile('two-sheets.xlsx');
    const { deps, json } = harness(attachmentGmail('sales.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', workbook));
    await getAttachmentTextCommand(['m1', 'a1'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('get_attachment_text');
    const result = json();
    expect(Object.keys(result)).toEqual(['name', 'format', 'text', 'truncated', 'sheets']);
    expect(result).toMatchObject({ name: 'sales.xlsx', format: 'xlsx', truncated: false, sheets: [{ name: 'Sales', rows: 4, columns: 4 }, { name: 'Notes', rows: 2, columns: 3 }] });
  });

  it('passes --offset through, printing the page from it with where it lies in the whole text', async () => {
    // 5200 numbered lines of 99 bytes: 514800 bytes, of which lines 5171 to 5199 start at byte 511929.
    const { deps, json } = harness(attachmentGmail('log.txt', 'text/plain', Buffer.from(numberedLines(0, 5199))));
    await getAttachmentTextCommand(['m1', 'a1', '--offset', '511929'], deps);
    expect(json()).toEqual({
      name: 'log.txt', format: 'txt', text: numberedLines(5171, 5199), truncated: false, sheets: null,
      offset: 511929, keptBytes: 2871, totalBytes: 514800, nextOffset: null,
    });
  });

  it('refuses with exit 2 and nothing on stdout an --offset that is not a whole number, past the end of the text or inside a character', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      // "éé\n" is 5 bytes: byte 1 is inside the first é.
      for (const offset of ['-1', '1.5', 'end', '6', '1']) {
        const { deps, out } = harness(attachmentGmail('short.txt', 'text/plain', Buffer.from('éé\n')));
        expect(await runCli('gmail-get-attachment-text', getAttachmentTextCommand, ['m1', 'a1', '--offset', offset], deps), offset).toBe(2);
        expect(out, offset).toEqual([]);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('exits 6 with one line naming the cause for a file it cannot read, and nothing on stdout', async () => {
    const stderr: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => { stderr.push(String(chunk)); return true; });
    try {
      for (const [filename, mimeType, bytes, line] of [
        ['secret.pdf', 'application/pdf', fixtureFile('protected.pdf'), 'Failed to get attachment text: protected file: the PDF needs a password to open'],
        ['locked.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fixtureFile('encrypted.xlsx'), 'Failed to get attachment text: encrypted file: the workbook is encrypted with a password'],
        ['broken.pdf', 'application/pdf', Buffer.from('%PDF-1.4 truncated'), 'Failed to get attachment text: corrupt file: the PDF cannot be read'],
      ] as const) {
        stderr.length = 0;
        const { deps, out } = harness(attachmentGmail(filename, mimeType, bytes));
        expect(await runCli('gmail-get-attachment-text', getAttachmentTextCommand, ['m1', 'a1'], deps)).toBe(6);
        expect(out).toEqual([]);
        expect(stderr).toEqual([`${line}\n`]);
      }
      const { deps } = harness(attachmentGmail('logo.png', 'image/png', Buffer.from('89504e47', 'hex')));
      expect(await runCli('gmail-get-attachment-text', getAttachmentTextCommand, ['m1', 'a1'], deps)).toBe(6);
      expect(stderr.at(-1)).toMatch(/^Failed to get attachment text: unsupported file: logo\.png \(image\/png\)/);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('documents the formats, the output and the exit codes in --help', async () => {
    const { deps, out } = harness();
    await getAttachmentTextCommand(['--help'], deps);
    const help = out.join('');
    for (const expected of ['PDF', 'DOCX', 'XLSX', 'XLSM', 'XLS', 'CSV', 'text/*', '{name, format, text, truncated, sheets', '6 ', 'protected', 'encrypted', 'corrupt', 'unsupported']) {
      expect(help, expected).toContain(expected);
    }
  });

  it('needs both ids', async () => {
    const { deps } = harness();
    await expect(getAttachmentTextCommand(['m1'], deps)).rejects.toThrow(UsageError);
    expect(deps.gmail).not.toHaveBeenCalled();
  });
});

describe('gmail-batch-fetch-window', () => {
  const WATERMARK = '2026-09-07T12:00:00Z';

  it('runs the tool with its defaults and prints its result unchanged, writing the manifest files', async () => {
    const fake = fakeGmail();
    const { deps, json } = harness(fake.gmail);
    await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', dir], deps);
    expect(deps.gmail).toHaveBeenCalledWith('batch_fetch_window');
    const result = json();
    expect(result).toMatchObject({ status: 'ok', listed: 0, inWindow: 0, maxMessages: 2000, truncated: false, failures: [] });
    // cross_check defaults to true: the spam, trash and anywhere listings ran.
    expect(result.crossCheck.status).toBe('consistent');
    expect(fake.list.mock.calls.map(([params]) => params.q)).toEqual(expect.arrayContaining([expect.stringContaining('in:spam')]));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ listed: 0, inWindow: 0, messages: [] });
    expect(manifest).not.toHaveProperty('status');
    expect(fs.existsSync(path.join(dir, 'window-metadata.json'))).toBe(true);
  });

  it('passes --no-cross-check and --max-messages through', async () => {
    const fake = fakeGmail();
    const { deps, json } = harness(fake.gmail);
    await batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', dir, '--no-cross-check', '--max-messages', '5'], deps);
    expect(json()).toMatchObject({ maxMessages: 5, crossCheck: { status: 'skipped' } });
    expect(fake.list).toHaveBeenCalledTimes(1);
  });

  it('rejects a zoneless watermark, a relative directory and a bad --max-messages before calling Gmail', async () => {
    const { deps } = harness();
    for (const argv of [
      ['--watermark', '2026-09-07T12:00:00', '--output-dir', dir],
      ['--watermark', WATERMARK, '--output-dir', 'relative/dir'],
      ['--watermark', WATERMARK, '--output-dir', dir, '--max-messages', '0'],
      ['--watermark', WATERMARK, '--output-dir', dir, '--max-messages', '1.5'],
      ['--output-dir', dir],
    ]) {
      const failed = await batchFetchWindowCommand(argv, deps).catch(error => error);
      expect(mapErrorToExitCode(failed), argv.join(' ')).toBe(2);
    }
    expect(deps.gmail).not.toHaveBeenCalled();
  });

  it('passes --until through, and the result carries it as given', async () => {
    const { deps, json } = harness();
    await batchFetchWindowCommand(['--watermark', WATERMARK, '--until', '2026-09-08T12:00:00.500+01:00', '--output-dir', dir], deps);
    expect(json()).toMatchObject({ status: 'ok', until: '2026-09-08T12:00:00.500+01:00' });
  });

  it('refuses an --until before the watermark or without a zone with exit 2, nothing on stdout and the output directory untouched', async () => {
    fs.writeFileSync(path.join(dir, 'manifest.json'), 'earlier manifest');
    const { deps, out } = harness();
    for (const until of ['2026-09-07T11:59:59.999Z', '2026-09-08T12:00:00']) {
      const failed = await batchFetchWindowCommand(['--watermark', WATERMARK, '--until', until, '--output-dir', dir], deps).catch(error => error);
      expect(mapErrorToExitCode(failed), until).toBe(2);
    }
    expect(out).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(['manifest.json']);
    expect(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).toBe('earlier manifest');
  });

  it('refuses a foreign messages/ directory and prints or deletes nothing', async () => {
    fs.mkdirSync(path.join(dir, 'messages'));
    fs.writeFileSync(path.join(dir, 'messages', 'keep.txt'), 'mine');
    const { deps, out } = harness();
    await expect(batchFetchWindowCommand(['--watermark', WATERMARK, '--output-dir', dir], deps)).rejects.toThrow(/refusing to delete/);
    expect(out).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'messages', 'keep.txt'), 'utf8')).toBe('mine');
  });
});

describe('the htmlBody fields in --help', () => {
  it.each([
    ['gmail-get-message', getMessageCommand],
    ['gmail-batch-fetch-window', batchFetchWindowCommand],
    ['gmail-get-thread', getThreadCommand],
    ['gmail-get-inbox-with-threads', getInboxWithThreadsCommand],
    ['gmail-download-email', downloadEmailCommand],
  ] as const)('%s documents htmlBody and htmlBodyError', async (_name, command) => {
    const { deps, out } = harness();
    await command(['--help'], deps);
    const help = out.join('').replace(/\s+/g, ' ');
    for (const expected of ['htmlBody', 'htmlBodyError', 'null when the message has no HTML part']) {
      expect(help, expected).toContain(expected);
    }
  });
});

// A thread of a stubbed message (the plain part only points at the HTML part) and a plain one.
function threadGmail() {
  const stubbed = { id: 's1', threadId: 'th1', labelIds: ['INBOX'], payload: { mimeType: 'multipart/alternative', headers: [{ name: 'Subject', value: 'Notice' }], parts: [
    { mimeType: 'text/plain', body: { data: b64('This is an HTML message; reading this requires an HTML-capable mail reader.') } },
    { mimeType: 'text/html', body: { data: b64('<p>The real notice</p>') } },
  ] } };
  const get = vi.fn(async (params: { id: string; format?: string }) => ({ data: { id: params.id, messages: [stubbed, message] } }));
  const list = vi.fn(async (_params: { q?: string; maxResults?: number }) => ({ data: { threads: [{ id: 'th1', snippet: 's', historyId: 'h' }] } }));
  return { gmail: { users: { threads: { get, list } } } as unknown as gmail_v1.Gmail, get, list };
}

// Each command line is refused as a usage error (exit 2) by command, run against threadGmail.
async function expectUsageErrors(command: (argv: string[], deps: CliDeps) => Promise<unknown>, argvs: string[][]) {
  for (const argv of argvs) {
    const failed = await command(argv, harness(threadGmail().gmail).deps).catch(error => error);
    expect(mapErrorToExitCode(failed), argv.join(' ')).toBe(2);
  }
}

describe('gmail-get-thread', () => {
  it('prints get_thread\'s result, the stubbed message with its HTML part as text and bodySource', async () => {
    const fake = threadGmail();
    const { deps, json } = harness(fake.gmail);
    await getThreadCommand(['th1'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('get_thread');
    expect(fake.get).toHaveBeenCalledWith({ userId: 'me', id: 'th1', format: 'full' });
    const result = json();
    expect(result).toMatchObject({ threadId: 'th1', messageCount: 2 });
    expect(result.messages[0]).toMatchObject({ messageId: 's1', body: 'The real notice', bodySource: 'html-over-stub', htmlBody: '<p>The real notice</p>' });
    expect(result.messages[1]).toMatchObject({ messageId: 'm1', body: 'Plain body', bodySource: 'text' });
    expect(result.messages[1].htmlBody).toContain('<p>See ');
  });

  it('passes --format through and refuses a missing thread id or an unknown format', async () => {
    const fake = threadGmail();
    await getThreadCommand(['th1', '--format', 'minimal'], harness(fake.gmail).deps);
    expect(fake.get).toHaveBeenCalledWith({ userId: 'me', id: 'th1', format: 'minimal' });
    await expectUsageErrors(getThreadCommand, [[], ['th1', '--format', 'raw'], ['th1', 'extra']]);
  });
});

describe('gmail-get-inbox-with-threads', () => {
  it('prints the expanded threads by default, with the tool\'s query and limit defaults', async () => {
    const fake = threadGmail();
    const { deps, json } = harness(fake.gmail);
    await getInboxWithThreadsCommand([], deps);
    expect(deps.gmail).toHaveBeenCalledWith('get_inbox_with_threads');
    expect(fake.list).toHaveBeenCalledWith({ userId: 'me', q: 'in:inbox', maxResults: 50 });
    const result = json();
    expect(result.resultCount).toBe(1);
    expect(result.threads[0].messages[0]).toMatchObject({ body: 'The real notice', bodySource: 'html-over-stub' });
  });

  it('passes --query and --max-results, and gives summaries with --no-expand-threads', async () => {
    const fake = threadGmail();
    const { deps, json } = harness(fake.gmail);
    await getInboxWithThreadsCommand(['--query', 'is:unread', '--max-results', '5', '--no-expand-threads'], deps);
    expect(fake.list).toHaveBeenCalledWith({ userId: 'me', q: 'is:unread', maxResults: 5 });
    expect(json().threads[0]).toMatchObject({ threadId: 'th1', messageCount: 2 });
    expect(json().threads[0]).not.toHaveProperty('messages');
    await expectUsageErrors(getInboxWithThreadsCommand, [['--max-results', '0']]);
  });
});

describe('gmail-list-inbox-threads', () => {
  it('prints each thread summarised by its latest message, with the tool\'s query and limit defaults', async () => {
    const fake = threadGmail();
    const { deps, json } = harness(fake.gmail);
    await listInboxThreadsCommand([], deps);
    expect(deps.gmail).toHaveBeenCalledWith('list_inbox_threads');
    expect(fake.list).toHaveBeenCalledWith({ userId: 'me', q: 'in:inbox', maxResults: 50 });
    expect(fake.get).toHaveBeenCalledWith({ userId: 'me', id: 'th1', format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] });
    expect(json()).toEqual({
      resultCount: 1,
      threads: [{ threadId: 'th1', snippet: 's', historyId: 'h', messageCount: 2, latestMessage: { from: 'Billing <billing@example.com>', subject: 'Invoice', date: 'Mon, 07 Sep 2026 14:00:00 +0000' } }],
    });
  });

  it('passes --query and --max-results, and refuses a bad limit or an argument', async () => {
    const fake = threadGmail();
    await listInboxThreadsCommand(['--query', 'is:unread', '--max-results', '5'], harness(fake.gmail).deps);
    expect(fake.list).toHaveBeenCalledWith({ userId: 'me', q: 'is:unread', maxResults: 5 });
    await expectUsageErrors(listInboxThreadsCommand, [['--max-results', '0'], ['extra']]);
  });
});

describe('gmail-get-profile', () => {
  it("prints get_gmail_profile's result and takes no argument", async () => {
    const getProfile = vi.fn(async () => ({ data: { historyId: 'h-77' } }));
    const gmail = { users: { getProfile } } as unknown as gmail_v1.Gmail;
    const { deps, json } = harness(gmail);
    await getProfileCommand([], deps);
    expect(deps.gmail).toHaveBeenCalledWith('get_gmail_profile');
    expect(getProfile).toHaveBeenCalledWith({ userId: 'me', fields: 'historyId' });
    expect(json()).toEqual({ historyId: 'h-77' });
    const failed = await getProfileCommand(['extra'], harness(gmail).deps).catch(error => error);
    expect(mapErrorToExitCode(failed)).toBe(2);
  });
});

describe('gmail-list-message-ids', () => {
  const idsGmail = () => {
    const list = vi.fn(async (_params: Record<string, unknown>) => ({ data: { messages: [{ id: 'm1' }, { id: 'm2' }, { id: 'm1' }], nextPageToken: 'p2' } }));
    return { gmail: { users: { messages: { list } } } as unknown as gmail_v1.Gmail, list };
  };

  it("prints one page of message ids with the tool's limit of 500 by default", async () => {
    const fake = idsGmail();
    const { deps, json } = harness(fake.gmail);
    await listMessageIdsCommand([], deps);
    expect(deps.gmail).toHaveBeenCalledWith('list_gmail_message_ids');
    expect(fake.list).toHaveBeenCalledWith(expect.objectContaining({ maxResults: 500, pageToken: undefined }));
    expect(json()).toEqual({ messageIds: ['m1', 'm2'], nextPageToken: 'p2' });
  });

  it('passes --page-token and --max-results, and refuses a limit outside 1 to 500', async () => {
    const fake = idsGmail();
    await listMessageIdsCommand(['--page-token', 'p2', '--max-results', '10'], harness(fake.gmail).deps);
    expect(fake.list).toHaveBeenCalledWith(expect.objectContaining({ maxResults: 10, pageToken: 'p2' }));
    for (const argv of [['--max-results', '501'], ['--max-results', '0'], ['extra']]) {
      const failed = await listMessageIdsCommand(argv, harness(idsGmail().gmail).deps).catch(error => error);
      expect(mapErrorToExitCode(failed), argv.join(' ')).toBe(2);
    }
  });
});

describe('gmail-list-added-history', () => {
  it('prints the messages added since a history id, with --page-token and --max-results passed through', async () => {
    const list = vi.fn(async (_params: Record<string, unknown>) => ({ data: { history: [{ messagesAdded: [{ message: { id: 'm9' } }] }], historyId: 'h-20' } }));
    const gmail = { users: { history: { list } } } as unknown as gmail_v1.Gmail;
    const { deps, json } = harness(gmail);
    await listAddedHistoryCommand(['h-10', '--page-token', 'p', '--max-results', '20'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('list_gmail_added_history');
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ startHistoryId: 'h-10', pageToken: 'p', maxResults: 20 }));
    expect(json()).toEqual({ status: 'ok', messageIds: ['m9'], historyId: 'h-20' });
  });

  it('prints cursor_expired for a history id Gmail no longer has, and refuses a missing one', async () => {
    const list = vi.fn(async () => { throw httpError(404); });
    const { deps, json } = harness({ users: { history: { list } } } as unknown as gmail_v1.Gmail);
    await listAddedHistoryCommand(['h-1'], deps);
    expect(json()).toEqual({ status: 'cursor_expired', startHistoryId: 'h-1' });
    const failed = await listAddedHistoryCommand([], harness().deps).catch(error => error);
    expect(mapErrorToExitCode(failed)).toBe(2);
  });
});

describe('gmail-batch-get-index-metadata', () => {
  const batchPart = (index: number, id: string) => [
    '--batch_response',
    'Content-Type: application/http',
    `Content-ID: <response-gmail-index-${index}>`,
    '',
    'HTTP/1.1 200 OK',
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify({ id, internalDate: '1710000000000', labelIds: ['INBOX'] }),
  ].join('\r\n');

  it("fetches each message's index metadata through the tool's OAuth client and prints the tool's result", async () => {
    const request = vi.fn(async () => ({
      data: `${batchPart(0, 'm1')}\r\n${batchPart(1, 'm2')}\r\n--batch_response--\r\n`,
      headers: new Headers({ 'content-type': 'multipart/mixed; boundary=batch_response' }),
    }));
    const { deps, json } = harness(fakeGmail().gmail, { request });
    await batchGetIndexMetadataCommand(['m1', 'm2'], deps);
    expect(deps.oauth).toHaveBeenCalledWith('batch_get_gmail_index_metadata');
    expect(deps.gmail).not.toHaveBeenCalled();
    expect(json()).toEqual({
      messages: [
        { id: 'm1', internalDate: '1710000000000', labelIds: ['INBOX'] },
        { id: 'm2', internalDate: '1710000000000', labelIds: ['INBOX'] },
      ],
      missingMessageIds: [],
    });
  });

  it('exits 4 for a rate-limited batch request and 3 for a refused one, whose JSON bodies come as text', async () => {
    const rejected = (reason: string) => Object.assign(new Error('HTTP 403'), {
      response: { status: 403, data: JSON.stringify({ error: { code: 403, message: 'm', errors: [{ reason }] } }) },
    });
    for (const [reason, code] of [['rateLimitExceeded', 4], ['userRateLimitExceeded', 4], ['insufficientPermissions', 3]] as const) {
      const request = vi.fn(async () => { throw rejected(reason); });
      const failed = await batchGetIndexMetadataCommand(['m1'], harness(fakeGmail().gmail, { request }).deps).catch(error => error);
      expect(mapErrorToExitCode(failed), reason).toBe(code);
    }
  });

  it('refuses no message id or more than 50 before calling Gmail', async () => {
    for (const argv of [[], Array.from({ length: 51 }, (_, index) => `m${index}`)]) {
      const { deps } = harness();
      const failed = await batchGetIndexMetadataCommand(argv, deps).catch(error => error);
      expect(mapErrorToExitCode(failed), `${argv.length} ids`).toBe(2);
      expect(deps.oauth).not.toHaveBeenCalled();
    }
  });
});

describe('gmail-list-labels', () => {
  it('prints the label counts and the system and user labels', async () => {
    const labels = [
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'Label_1', name: 'Receipts', type: 'user' },
    ];
    const list = vi.fn(async () => ({ data: { labels } }));
    const { deps, json } = harness({ users: { labels: { list } } } as unknown as gmail_v1.Gmail);
    await listLabelsCommand([], deps);
    expect(deps.gmail).toHaveBeenCalledWith('list_email_labels');
    expect(json()).toEqual({ count: { total: 2, system: 1, user: 1 }, system: [labels[0]], user: [labels[1]] });
    const failed = await listLabelsCommand(['extra'], harness().deps).catch(error => error);
    expect(mapErrorToExitCode(failed)).toBe(2);
  });
});

describe('gmail-list-filters and gmail-get-filter', () => {
  const filter = { id: 'f1', criteria: { from: 'billing@example.com' }, action: { addLabelIds: ['Label_1'] } };
  const filterGmail = () => {
    const list = vi.fn(async () => ({ data: { filter: [filter] } }));
    const get = vi.fn(async ({ id }: { id: string }) => {
      if (id !== 'f1') throw Object.assign(httpError(404), { code: 404 });
      return { data: filter };
    });
    return { users: { settings: { filters: { list, get } } } } as unknown as gmail_v1.Gmail;
  };

  it('gmail-list-filters prints the count and every filter', async () => {
    const { deps, json } = harness(filterGmail());
    await listFiltersCommand([], deps);
    expect(deps.gmail).toHaveBeenCalledWith('list_filters');
    expect(json()).toEqual({ count: 1, filters: [filter] });
    const failed = await listFiltersCommand(['extra'], harness(filterGmail()).deps).catch(error => error);
    expect(mapErrorToExitCode(failed)).toBe(2);
  });

  it('gmail-get-filter prints one filter, exits 5 for an unknown id and 2 without one', async () => {
    const { deps, json } = harness(filterGmail());
    await getFilterCommand(['f1'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('get_filter');
    expect(json()).toEqual(filter);
    const missing = await getFilterCommand(['f9'], harness(filterGmail()).deps).catch(error => error);
    expect(mapErrorToExitCode(missing)).toBe(5);
    expect(missing.message).toContain('Filter with ID "f9" not found.');
    const usage = await getFilterCommand([], harness(filterGmail()).deps).catch(error => error);
    expect(mapErrorToExitCode(usage)).toBe(2);
  });
});

describe('gmail-download-email', () => {
  it('saves the message as <id>.<format> and prints the tool\'s result', async () => {
    const { deps, json } = harness();
    await downloadEmailCommand(['m1', '--save-path', dir, '--format', 'txt'], deps);
    expect(deps.gmail).toHaveBeenCalledWith('download_email');
    const saved = path.join(dir, 'm1.txt');
    expect(json()).toMatchObject({ status: 'saved', path: saved, messageId: 'm1', subject: 'Invoice' });
    expect(fs.readFileSync(saved, 'utf8')).toContain('Plain body');
  });

  it('defaults to json, and refuses a missing --save-path, an unknown format or an --output over the saved file', async () => {
    const { deps } = harness();
    await downloadEmailCommand(['m1', '--save-path', dir], deps);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'm1.json'), 'utf8')).body.plain).toBe('Plain body');
    for (const argv of [['m1'], ['m1', '--save-path', dir, '--format', 'pdf'], ['m1', '--save-path', dir, '--output', path.join(dir, 'm1.json')]]) {
      const failed = await downloadEmailCommand(argv, harness().deps).catch(error => error);
      expect(mapErrorToExitCode(failed), argv.join(' ')).toBe(2);
    }
  });

  it.each([
    { format: 'html', plain: 'Plain body' },
    { format: 'txt', plain: 'Plain text version not available.' },
  ])("exits with Gmail's not-found code when --format $format needs an HTML part it cannot fetch", async ({ format, plain }) => {
    const deferred = { ...message, payload: { ...message.payload, parts: [
      { mimeType: 'text/plain', body: { data: b64(plain) } },
      { mimeType: 'text/html', body: { attachmentId: 'html-1' } },
    ] } };
    const attachmentsGet = async () => { throw Object.assign(new Error('gone'), { response: { status: 404 } }); };
    const gmail = { users: { messages: { get: async () => ({ data: deferred }), attachments: { get: attachmentsGet } } } } as unknown as gmail_v1.Gmail;
    const failed = await downloadEmailCommand(['m1', '--save-path', dir, '--format', format], harness(gmail).deps).catch(error => error);
    expect(mapErrorToExitCode(failed)).toBe(5);
    expect(fs.existsSync(path.join(dir, `m1.${format}`))).toBe(false);
  });
});

// The sections of a help text a consumer reads result fields from: each heading that starts
// with "Result" and ends with ":", with its field lines, "  name (type): meaning", up to the
// next blank line. A wrapped meaning continues on lines indented further, which name no field.
function resultSections(help: string): Map<string, Map<string, { type: string; meaning: string }>> {
  const sections = new Map<string, Map<string, { type: string; meaning: string }>>();
  let current: Map<string, { type: string; meaning: string }> | undefined;
  for (const line of help.split('\n')) {
    if (/^Result.*:$/.test(line)) {
      current = new Map();
      sections.set(line.slice(0, -1), current);
    } else if (line === '') {
      current = undefined;
    } else {
      const field = /^ {2}(\S+) \(([^)]+)\): (.*)$/.exec(line);
      if (current && field) current.set(field[1], { type: field[2], meaning: field[3] });
    }
  }
  return sections;
}

// The objects in a value that hold a field path's last field: the value itself for a top-level
// field, the items of an array for a step that ends in [].
function holdersOf(value: unknown, name: string): Array<Record<string, unknown>> {
  let found: unknown[] = [value];
  for (const step of name.split('.').slice(0, -1)) {
    const key = step.replace(/\[\]$/, '');
    found = found.flatMap(item => {
      const next = kindOf(item) === 'object' ? (item as Record<string, unknown>)[key] : undefined;
      if (step.endsWith('[]')) return Array.isArray(next) ? next : [];
      return next === undefined ? [] : [next];
    });
  }
  return found.filter(item => kindOf(item) === 'object') as Array<Record<string, unknown>>;
}

// The JSON kind of a value, in the words a Result fields type uses.
const kindOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

// Every field path of a JSON value with the kinds it holds: an object's field as name.field, an
// array's object items' fields as name[].field, and the kinds of an array's items under name[].
function fieldKinds(value: unknown, found = new Map<string, Set<string>>(), prefix = ''): Map<string, Set<string>> {
  const add = (key: string, kind: string) => found.set(key, (found.get(key) ?? new Set()).add(kind));
  if (Array.isArray(value)) {
    for (const item of value) {
      add(`${prefix}[]`, kindOf(item));
      if (kindOf(item) === 'object' || kindOf(item) === 'array') fieldKinds(item, found, `${prefix}[]`);
    }
  } else if (kindOf(value) === 'object') {
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
      const name = prefix === '' ? key : `${prefix}.${key}`;
      add(name, kindOf(field));
      if (kindOf(field) === 'object' || kindOf(field) === 'array') fieldKinds(field, found, name);
    }
  }
  return found;
}

// Where the help's Result sections and a command's outputs disagree, one line each: a section
// with no output or an output with no section, a field the output carries that the help does not
// name, a field the help names that no output carries, a kind the field's type does not allow,
// a kind the type allows that no output gives, and a field whose meaning starts "Always" missing
// from an object that holds its siblings. A type is its alternatives joined by " or ",
// "array of <kind>" being an array of items of that kind.
function resultMismatches(sections: Map<string, Map<string, { type: string; meaning: string }>>, outputs: Record<string, unknown[]>): string[] {
  const gaps: string[] = [];
  for (const heading of new Set([...sections.keys(), ...Object.keys(outputs)])) {
    const declared = sections.get(heading);
    const values = outputs[heading];
    if (declared === undefined || values === undefined) {
      gaps.push(`${heading}: ${declared === undefined ? 'not in the help' : 'no output'}`);
      continue;
    }
    const seen = new Map<string, Set<string>>();
    for (const value of values) {
      for (const [name, kinds] of fieldKinds(value)) seen.set(name, new Set([...(seen.get(name) ?? []), ...kinds]));
    }
    const fields = [...seen.keys()].filter(name => !name.endsWith('[]'));
    for (const name of fields.filter(name => !declared.has(name))) gaps.push(`${heading}: ${name} is not named`);
    for (const name of [...declared.keys()].filter(name => !seen.has(name))) gaps.push(`${heading}: ${name} is in no output`);
    for (const [name, { meaning }] of declared) {
      const key = name.split('.').at(-1)!;
      if (meaning.startsWith('Always') && values.some(value => holdersOf(value, name).some(holder => !(key in holder)))) {
        gaps.push(`${heading}: ${name} is not always there`);
      }
    }
    for (const name of fields.filter(name => declared.has(name))) {
      const { type } = declared.get(name)!;
      const alternatives = type.split(' or ');
      const itemKinds = alternatives.filter(kind => kind.startsWith('array of ')).map(kind => kind.slice('array of '.length));
      const allowed = new Set(alternatives.map(kind => (kind.startsWith('array of ') ? 'array' : kind)));
      const kinds = seen.get(name)!;
      const items = seen.get(`${name}[]`) ?? new Set<string>();
      for (const kind of kinds) if (!allowed.has(kind)) gaps.push(`${heading}: ${name} holds ${kind}, typed ${type}`);
      for (const kind of items) if (!itemKinds.includes(kind)) gaps.push(`${heading}: ${name} holds items of ${kind}, typed ${type}`);
      for (const kind of alternatives) {
        const given = kind.startsWith('array of ') ? items.has(kind.slice('array of '.length)) : kinds.has(kind);
        if (!given) gaps.push(`${heading}: ${name} never holds ${kind}, typed ${type}`);
      }
    }
  }
  return gaps;
}

// A Gmail serving data for every message, whose deferred parts all fail with a 404.
const gmailWithLostParts = (data: unknown) => ({ users: { messages: {
  get: async () => ({ data }),
  attachments: { get: async () => { throw httpError(404); } },
} } }) as unknown as gmail_v1.Gmail;

// A message giving every field it can when each part reads: a Message-ID, a multipart/alternative
// node, an attachment and a calendar reply.
const readableMessage = { ...message, payload: { mimeType: 'multipart/mixed', headers: [...message.payload.headers, { name: 'Message-ID', value: '<inv.7@example.com>' }], parts: [
  { partId: '0', mimeType: 'multipart/alternative', parts: [
    { partId: '0.0', mimeType: 'text/plain', body: { data: b64('Invoice 7 attached') } },
    { partId: '0.1', mimeType: 'text/html', body: { data: b64('<p>Invoice 7 attached</p>') } },
  ] },
  { partId: '1', mimeType: 'application/pdf', filename: 'invoice-7.pdf', body: { attachmentId: 'att-7', size: 70 } },
  { partId: '1.5', mimeType: 'text/csv', filename: 'lines-7.csv', body: { data: b64('item,price\n'), size: 11 } },
  { partId: '2', mimeType: 'text/calendar', body: { data: b64('BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nBEGIN:VEVENT\r\nUID:u7\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:carol@example.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n') } },
] } };

// A message whose plain, HTML and calendar parts are all deferred, so none of them reads from a
// gmailWithLostParts.
const unreadableMessage = { ...message, payload: { mimeType: 'multipart/mixed', headers: message.payload.headers, parts: [
  { partId: '0', mimeType: 'multipart/alternative', parts: [
    { partId: '0.0', mimeType: 'text/plain', body: { attachmentId: 'plain-7' } },
    { partId: '0.1', mimeType: 'text/html', body: { attachmentId: 'html-7' } },
  ] },
  { partId: '1', mimeType: 'text/calendar', body: { attachmentId: 'calendar-7' } },
] } };

// The runs of gmail-batch-fetch-window between them giving every field and kind: a window from
// the watermark of a readable message with a named inline part, a message in no thread none of
// whose deferred parts can be fetched and one of whose headers has no value, and a message Gmail
// no longer has, its spam listing failing with a 404 and its trash listing with no status, and
// in:anywhere returning a message no other listing holds; a window with an end and no
// cross-check; and a window from the epoch holding a message Gmail gives a null date. Each run
// writes into its own directory under dir.
async function windowRuns(): Promise<Array<{ printed: unknown; out: string }>> {
  // The watermark's second, as the window's after: bound counts it.
  const second = Date.parse('2026-09-07T12:00:00Z') / 1000;
  // A Gmail listing ids by query, failing a query whose listing is an error, and serving each
  // message in messages, every other message and every deferred part failing with a 404.
  const gmailFor = (listings: Record<string, string[] | Error>, messages: Record<string, unknown> = {}) => ({ users: {
    getProfile: async () => ({ data: { emailAddress: 'me@example.com' } }),
    messages: {
      list: async ({ q }: { q: string }) => {
        const listing = listings[q];
        if (listing === undefined || listing instanceof Error) throw listing ?? new Error(`unexpected query ${q}`);
        return { data: { messages: listing.map(id => ({ id })) } };
      },
      get: async ({ id }: { id: string }) => {
        if (!(id in messages)) throw httpError(404);
        return { data: messages[id] };
      },
      attachments: { get: async () => { throw httpError(404); } },
    },
  } }) as unknown as gmail_v1.Gmail;
  const received = (id: string, at: number, payload: unknown, extra: Record<string, unknown> = {}) =>
    ({ ...message, id, internalDate: String(at), snippet: `about ${id}`, payload, ...extra });
  const open = gmailFor({
    [`after:${second - 1} -in:spam -in:trash`]: ['readable', 'unreadable', 'gone'],
    [`after:${second - 1} in:spam`]: httpError(404),
    [`after:${second - 1} in:trash`]: new Error('listing lost'),
    [`after:${second - 1} in:anywhere`]: ['readable', 'unreadable', 'gone', 'ghost'],
  }, {
    readable: received('readable', second * 1000 + 1000, { ...readableMessage.payload, parts: [
      ...readableMessage.payload.parts,
      { partId: '3', mimeType: 'text/csv', filename: 'totals.csv', body: { data: b64('a,b\n'), size: 4 } },
    ] }),
    unreadable: received('unreadable', second * 1000 + 2000, {
      ...unreadableMessage.payload,
      headers: [...unreadableMessage.payload.headers, { name: 'Subject', value: null }],
    }, { threadId: null }),
  });
  const bounded = gmailFor({ [`after:${second - 1} before:${second + 86401} -in:spam -in:trash`]: [] });
  const fromEpoch = gmailFor({ 'after:-1 -in:spam -in:trash': ['dateless'] }, {
    dateless: received('dateless', 0, readableMessage.payload, { internalDate: null }),
  });
  const printed = [];
  for (const { gmail, argv, out } of [
    { gmail: open, argv: ['--watermark', '2026-09-07T12:00:00Z'], out: path.join(dir, 'open') },
    { gmail: bounded, argv: ['--watermark', '2026-09-07T12:00:00Z', '--until', '2026-09-08T12:00:00Z', '--no-cross-check'], out: path.join(dir, 'bounded') },
    { gmail: fromEpoch, argv: ['--watermark', '1970-01-01T00:00:00Z', '--no-cross-check'], out: path.join(dir, 'epoch') },
  ]) {
    const { deps, json } = harness(gmail);
    await batchFetchWindowCommand(['--output-dir', out, ...argv], deps);
    printed.push({ printed: json(), out });
  }
  return printed;
}

// Each command whose help has Result sections, with a run of the command in each case that
// gives one of its optional fields, as every output of each section: what it prints under
// "Result fields", and each file it writes under "Result fields of <file>".
const RESULT_OUTPUTS: Array<[string, () => Promise<Record<string, unknown[]>>]> = [
  ['gmail-search', async () => {
    const { deps, json } = harness();
    await searchCommand(['from:billing@example.com'], deps);
    return { 'Result fields': [json()] };
  }],
  ['gmail-download-attachment', async () => {
    const { deps, json } = harness();
    await downloadAttachmentCommand(['m1', 'att-1', '--save-path', dir], deps);
    return { 'Result fields': [json()] };
  }],
  ['gmail-create-draft', async () => {
    const { deps, json } = harness(draftGmail().gmail);
    await createDraftCommand(['--to', 'alice@example.com', '--subject', 'Hi', '--body', 'Hello'], deps);
    return { 'Result fields': [json()] };
  }],
  ['gmail-get-attachment-text', async () => {
    const workbook = harness(attachmentGmail('sales.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fixtureFile('two-sheets.xlsx')));
    await getAttachmentTextCommand(['m1', 'a1'], workbook.deps);
    const paged = harness(attachmentGmail('notes.txt', 'text/plain', Buffer.from('one\ntwo\n')));
    await getAttachmentTextCommand(['m1', 'a1', '--offset', '0'], paged.deps);
    // 514800 bytes of text, cut at the 500 KB ceiling with a page after it.
    const cut = harness(attachmentGmail('log.txt', 'text/plain', Buffer.from(numberedLines(0, 5199))));
    await getAttachmentTextCommand(['m1', 'a1'], cut.deps);
    return { 'Result fields': [workbook.json(), paged.json(), cut.json()] };
  }],
  ['gmail-get-message', async () => {
    const runs = [harness(gmailWithLostParts(readableMessage)), harness(gmailWithLostParts(unreadableMessage))];
    for (const { deps } of runs) await getMessageCommand(['m1'], deps);
    return { 'Result fields': runs.map(({ json }) => json()) };
  }],
  ['gmail-batch-fetch-window', async () => {
    const runs = await windowRuns();
    const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const messageFiles = (out: string) => fs.readdirSync(path.join(out, 'messages'))
      .filter(name => /^\d+\.json$/.test(name)).map(name => read(path.join(out, 'messages', name)));
    return {
      'Result fields': runs.map(run => run.printed),
      'Result fields of messages/NNN.json': runs.flatMap(run => messageFiles(run.out)),
      'Result fields of manifest.json': runs.map(run => read(path.join(run.out, 'manifest.json'))),
      'Result fields of window-metadata.json': runs.map(run => read(path.join(run.out, 'window-metadata.json'))),
      'Result fields of messages/.batch-fetch-window': runs.map(run => read(path.join(run.out, 'messages', '.batch-fetch-window'))),
    };
  }],
];

// The get-attachment-text runs fork real extraction workers, so they get the worker's own limit.
describe('the Result fields sections of --help', { timeout: EXTRACTION_TIMEOUT_MS }, () => {
  it.each(RESULT_OUTPUTS)('%s names every field of its output with each type it gives, and no field it never gives', async (name, outputs) => {
    const command = COMMANDS.find(candidate => candidate.name === name)!;
    const { deps, out } = harness();
    await command.run(['--help'], deps);
    const signedIn = harness();
    await command.run(['--auth'], signedIn.deps);
    const given = { ...await outputs(), 'Result fields of --auth': [signedIn.json()] };
    expect(resultMismatches(resultSections(out.join('')), given)).toEqual([]);
  });
});
