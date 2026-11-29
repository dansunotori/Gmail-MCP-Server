import { finished } from 'stream/promises';
import { Splitter, type SplitterChunk } from '@zone-eu/mailsplit';
import emailAddresses from 'email-addresses';
import type { gmail_v1 } from 'googleapis';
import libmime from 'libmime';
import { describe, expect, it, vi } from 'vitest';
import { readEmail } from '../src/read-tools.js';
import { encodeCharset, exitCode, probeMessage, runCharsetCheck } from './live-charset-check.mjs';

const KOI8R_HELLO = [0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4];

describe('encodeCharset', () => {
  it('writes text in the named charset', () => {
    expect([...encodeCharset('Привет', 'koi8-r')]).toEqual(KOI8R_HELLO);
    expect([...encodeCharset('Пa ', 'windows-1251')]).toEqual([0xcf, 0x61, 0x20]);
  });

  it('refuses a character the charset cannot hold', () => {
    expect(() => encodeCharset('€', 'koi8-r')).toThrow('koi8-r has no byte for €');
  });
});

// One node of a submitted message's MIME tree as a MIME parser reads it: its declared type,
// charset and transfer encoding, its body transfer-decoded but left in its own charset (empty for
// a multipart node), and its child nodes in order.
interface SubmittedNode { mimeType: string; charset: string | false; encoding: string | false; bytes: Buffer; parts: SubmittedNode[] }

// A submitted message as a MIME parser reads it: its MIME tree, and the first value of each of
// the root's headers.
interface SubmittedMessage { root: SubmittedNode; header: (key: string) => string }

function transferDecoded(decoder: NodeJS.ReadWriteStream, body: Buffer[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const out: Buffer[] = [];
    decoder.on('data', (chunk: Buffer) => out.push(chunk));
    decoder.on('end', () => resolve(Buffer.concat(out)));
    decoder.on('error', reject);
    decoder.end(Buffer.concat(body));
  });
}

async function submittedMessage(raw: string): Promise<SubmittedMessage> {
  const chunks: SplitterChunk[] = [];
  const splitter = new Splitter();
  splitter.on('data', chunk => chunks.push(chunk));
  splitter.end(Buffer.from(raw));
  await finished(splitter);
  const nodes = chunks.flatMap(chunk => (chunk.type === 'node' ? [chunk] : []));
  type Node = (typeof nodes)[number];
  const read = async (node: Node): Promise<SubmittedNode> => ({
    mimeType: node.contentType || '',
    charset: node.charset || false,
    // mailsplit gives a node with no Content-Transfer-Encoding '' here, despite its false type.
    encoding: node.encoding || false,
    bytes: node.multipart ? Buffer.alloc(0) : await transferDecoded(node.getDecoder(), chunks.flatMap(chunk => (chunk.type === 'body' && chunk.node === node ? [chunk.value] : []))),
    parts: await Promise.all(nodes.filter(child => child.parentNode === node).map(read)),
  });
  const [root] = nodes;
  return { root: await read(root), header: key => (root.headers === false ? '' : root.headers.getFirst(key)) };
}

// The mailbox addresses an address header holds, by an RFC 5322 parser.
function addressesOf(header: string): string[] {
  return (emailAddresses.parseAddressList(header) ?? []).flatMap(entry => (entry.type === 'mailbox' ? [entry.address] : entry.addresses.map(mailbox => mailbox.address)));
}

// Whether a whole line of the message closes the multipart body with the boundary its
// Content-Type declares.
function closesBoundary(raw: string, contentType: string): boolean {
  const { boundary } = libmime.parseHeaderValue(contentType).params;
  return boundary !== undefined && raw.split('\r\n').includes(`--${boundary}--`);
}

// 'Привет' in each charset the probes use, from the charsets' code tables.
const HELLO_BYTES = {
  'koi8-r': KOI8R_HELLO,
  'windows-1251': [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2],
};

describe('probeMessage', () => {
  it('is a closed multipart/alternative message from and to the address, holding base64 plain and HTML parts in the charset', async () => {
    for (const [charset, hello] of Object.entries(HELLO_BYTES)) {
      const raw = probeMessage({ address: 'me@example.com', charset, text: 'Привет', html: '<p>Привет</p>' });
      const { root, header } = await submittedMessage(raw);
      expect({
        closed: closesBoundary(raw, header('content-type')),
        from: addressesOf(header('from')),
        to: addressesOf(header('to')),
      }, charset).toEqual({ closed: true, from: ['me@example.com'], to: ['me@example.com'] });
      expect(root, charset).toEqual({
        mimeType: 'multipart/alternative',
        charset: false,
        encoding: false,
        bytes: Buffer.alloc(0),
        parts: [
          { mimeType: 'text/plain', charset, encoding: 'base64', bytes: Buffer.from(hello), parts: [] },
          { mimeType: 'text/html', charset, encoding: 'base64', bytes: Buffer.from([0x3c, 0x70, 0x3e, ...hello, 0x3c, 0x2f, 0x70, 0x3e]), parts: [] },
        ],
      });
    }
  });
});

const CASE = { name: 'stored windows-1251', charset: 'windows-1251', text: 'Проверка кодировки ', html: '<p>Проверка кодировки </p>', served: 'attachments.get' };

// A Gmail that parses each inserted message and serves its MIME tree as the case says Gmail does,
// each node at its part path ('' for the root, '0', '1.0' below it): a leaf through
// attachments.get in the bytes it was written in, or inline decoded by the charset it declares
// into UTF-8. undeclared names the type whose Content-Type is served with no charset, and
// charsetName replaces the charset every leaf is served as declaring.
function fakeGmail(options: { stored: boolean; undeclared?: string; charsetName?: string; failRead?: boolean; failParts?: boolean }) {
  const held: SubmittedNode[] = [];
  const trashed: string[] = [];
  const childPath = (partId: string, index: number) => (partId === '' ? String(index) : `${partId}.${index}`);
  const payload = (node: SubmittedNode, partId: string): gmail_v1.Schema$MessagePart => {
    if (node.parts.length > 0) {
      return { partId, mimeType: node.mimeType, parts: node.parts.map((child, index) => payload(child, childPath(partId, index))) };
    }
    const declared = options.charsetName ?? node.charset;
    const headers = options.undeclared === node.mimeType || declared === false ? [] : [{ name: 'Content-Type', value: `${node.mimeType}; charset=${declared}` }];
    return options.stored
      ? { partId, mimeType: node.mimeType, headers, body: { attachmentId: `part-${partId}`, size: node.bytes.length } }
      : { partId, mimeType: node.mimeType, headers, body: { data: Buffer.from(new TextDecoder(node.charset || 'utf-8').decode(node.bytes)).toString('base64url') } };
  };
  const at = (node: SubmittedNode, partId: string): SubmittedNode => (partId === '' ? node : partId.split('.').reduce((parent, index) => parent.parts[Number(index)], node));
  const gmail = { users: {
    getProfile: vi.fn(async () => ({ data: { emailAddress: 'me@example.com' } })),
    messages: {
      insert: vi.fn(async (params: { media: { body: string } }) => {
        held.push((await submittedMessage(params.media.body)).root);
        return { data: { id: `m${held.length}` } };
      }),
      get: vi.fn(async ({ id }: { id: string }) => {
        if (options.failRead) throw new Error('read failed');
        return { data: { id, threadId: id, payload: payload(held[Number(id.slice(1)) - 1], '') } };
      }),
      attachments: { get: vi.fn(async ({ messageId, id }: { messageId: string; id: string }) => {
        if (options.failParts) throw Object.assign(new Error('gone'), { response: { status: 404 } });
        return { data: { data: at(held[Number(messageId.slice(1)) - 1], id.replace(/^part-/, '')).bytes.toString('base64url') } };
      }) },
      trash: vi.fn(async ({ id }: { id: string }) => { trashed.push(id); return { data: {} }; }),
    },
  } } as unknown as gmail_v1.Gmail;
  return { gmail, trashed };
}

describe('runCharsetCheck', () => {
  it('reports each part read back exactly as sent, served the expected way, and moves every message to Bin', async () => {
    const { gmail, trashed } = fakeGmail({ stored: true });
    const report = await runCharsetCheck({ gmail, readEmail, cases: [CASE] });
    expect(report.cases).toEqual([{
      name: 'stored windows-1251',
      charset: 'windows-1251',
      served: { plain: 'attachments.get', html: 'attachments.get' },
      servedAsExpected: true,
      text: { length: 19, replacementChars: 0, matchesSent: true },
      htmlBody: { length: 26, replacementChars: 0, matchesSent: true },
      errors: {},
    }]);
    expect(trashed).toEqual(['m1']);
    expect(exitCode(report)).toBe(0);
  });

  it('exits 1 when the plain part alone reads back garbled, as one with no declared charset does', async () => {
    const report = await runCharsetCheck({ gmail: fakeGmail({ stored: true, undeclared: 'text/plain' }).gmail, readEmail, cases: [CASE] });
    expect(report.cases[0].text).toMatchObject({ matchesSent: false });
    expect(report.cases[0].text.replacementChars).toBeGreaterThan(0);
    expect(report.cases[0].htmlBody).toMatchObject({ matchesSent: true });
    expect(exitCode(report)).toBe(1);
  });

  it('exits 1 when Gmail serves a part another way than the case expects, since the case then tests nothing', async () => {
    const report = await runCharsetCheck({ gmail: fakeGmail({ stored: false }).gmail, readEmail, cases: [CASE] });
    expect(report.cases[0]).toMatchObject({ served: { plain: 'inline', html: 'inline' }, servedAsExpected: false });
    expect(exitCode(report)).toBe(1);
  });

  it('exits 2 when Gmail fails to serve a part, which read_email reports as body-part-fetch rather than throwing', async () => {
    const report = await runCharsetCheck({ gmail: fakeGmail({ stored: true, failParts: true }).gmail, readEmail, cases: [CASE] });
    expect(report.cases[0].errors).toEqual({ plainBodyError: 'body-part-fetch: 404', htmlBodyError: 'body-part-fetch: 404' });
    expect(exitCode(report)).toBe(2);
  });

  it('exits 1 when read_email cannot decode a part, a charset failure being what the check looks for', async () => {
    const report = await runCharsetCheck({ gmail: fakeGmail({ stored: true, charsetName: 'x-no-such-charset' }).gmail, readEmail, cases: [CASE] });
    expect(report.cases[0].errors).toEqual({ plainBodyError: 'body-part-charset: x-no-such-charset', htmlBodyError: 'body-part-charset: x-no-such-charset' });
    expect(exitCode(report)).toBe(1);
  });

  it('still moves the message to Bin when reading it fails, and exits 2', async () => {
    const { gmail, trashed } = fakeGmail({ stored: true, failRead: true });
    const report = await runCharsetCheck({ gmail, readEmail, cases: [CASE] });
    expect(report.errors).toEqual([{ case: 'stored windows-1251', error: 'read failed' }]);
    expect(trashed).toEqual(['m1']);
    expect(exitCode(report)).toBe(2);
  });
});
