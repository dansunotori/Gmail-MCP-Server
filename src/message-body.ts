import type { gmail_v1 } from 'googleapis';
import { convert, type HtmlToTextOptions } from 'html-to-text';
import {
  failureCode,
  GmailRequestError,
  isAuthError,
  retryAttempts,
  toGmailRequestError,
  withGmailRetry,
  type GmailRetryOptions,
} from './gmail-sync.js';

export interface MessageHeader {
  name?: string | null;
  value?: string | null;
}

export interface MessagePart {
  // Gmail's identifier of the part in the MIME tree: '' for the root, '0', '1', '1.0' below it.
  partId?: string | null;
  mimeType?: string | null;
  filename?: string | null;
  headers?: MessageHeader[] | null;
  body?: {
    attachmentId?: string | null;
    size?: number | null;
    data?: string | null;
  } | null;
  parts?: MessagePart[] | null;
}

export interface MessageAttachment {
  filename: string;
  mimeType: string;
  size: number;
  attachmentId?: string;
  inlineBase64?: string;
}

export interface DeferredBody {
  mimeType: string;
  attachmentId: string;
  // The charset the part's Content-Type names, absent when it names none.
  charset?: string;
}

export interface ExtractedParts {
  text: string;
  html: string;
  attachments: MessageAttachment[];
  deferredBodies: DeferredBody[];
}

export interface BodyFailure {
  code: string;
  error: GmailRequestError;
  // Calls made to attachments.get for this part before it was given up on.
  attempts: number;
  // The type of the body part that could not be fetched: text/plain or text/html.
  mimeType: string;
}

// Which part a delivered body came from: the plain part, the HTML part of a message that has
// no plain part, or the HTML part because the plain part is only a stub.
export type BodySource = 'text' | 'html' | 'html-over-stub';

// The message's text/html part as delivered, whatever body was chosen: null when the message
// has no HTML part, and null with the reason in htmlBodyError when the part could not be
// fetched, so a failure never reads as an empty part.
export interface HtmlBodyFields {
  htmlBody: string | null;
  htmlBodyError?: string;
}

// One multipart/alternative node of the MIME tree: the text of its text/plain child and the
// markup of its text/html child, each null when it has none, and null with the reason in error
// when that child is deferred and could not be fetched or decoded.
export interface Alternative {
  partId: string;
  plain: string | null;
  html: string | null;
  error?: string;
}

export interface ResolvedBody extends ExtractedParts, HtmlBodyFields {
  body: string;
  bodySource: BodySource;
  // Each multipart/alternative node in MIME order, so the two renderings of one content can be
  // told from an HTML part outside it.
  alternatives: Alternative[];
  failures: BodyFailure[];
  // The reason a text/plain part could not be fetched, present only then, so a body chosen
  // without that part never reads as complete.
  plainBodyError?: string;
}

// A plain part longer than this is a real body even if it uses stub wording.
const STUB_MAX_LENGTH = 400;

// The wording senders use when the plain part only points at the HTML part. The one list
// both read_email and batch_fetch_window consult; matched case-insensitively against the
// plain part with its whitespace collapsed.
const STUB_PATTERNS: RegExp[] = [
  /\bhtml[- ]only\b/,
  /\bthis is an html (?:message|e-?mail)\b/,
  /\brequires an html[- ]capable (?:mail|e-?mail) (?:reader|client|program)\b/,
  /\b(?:e-?mail|mail) (?:client|program|reader|software) (?:does not|doesn['’]t|cannot|can['’]t|is unable to) (?:support|display|show|render|read) html\b/,
  /\bplain[- ]text version (?:of this (?:e-?mail|message) )?(?:is )?not available\b/,
  /\bview (?:it|this (?:e-?mail|message|newsletter)) (?:in|on) (?:your|a|the) (?:web )?browser\b/,
];

export function isPlainTextStub(text: string): boolean {
  const collapsed = text.replace(/\s+/g, ' ').trim().toLowerCase();
  return collapsed !== '' && collapsed.length <= STUB_MAX_LENGTH && STUB_PATTERNS.some(pattern => pattern.test(collapsed));
}

export function bodySourceOf(text: string, html: string): BodySource {
  const hasHtml = html.trim() !== '';
  if (text.trim() === '') {
    return hasHtml ? 'html' : 'text';
  }
  return hasHtml && isPlainTextStub(text) ? 'html-over-stub' : 'text';
}

// How a message with no plain part is delivered: tools that return the body inline
// (read_email, get_thread, get_inbox_with_threads) keep its HTML as it is; tools that write a
// text format (download_email's txt and json) convert it to text.
export type HtmlOnlyRule = 'keep-html' | 'convert-html';

// The body every tool that returns one chooses, by bodySourceOf: the plain part as it is, or
// the HTML part converted to text over a stub, or the HTML part as htmlOnly says.
export function selectBody(text: string, html: string, htmlOnly: HtmlOnlyRule): { body: string; bodySource: BodySource } {
  const bodySource = bodySourceOf(text, html);
  if (bodySource === 'text') return { body: text, bodySource };
  if (bodySource === 'html' && htmlOnly === 'keep-html') return { body: html, bodySource };
  return { body: htmlToText(html), bodySource };
}

// A text part inline in a format=full message arrives in UTF-8 whatever charset its
// Content-Type names (windows-1251 and KOI8-R parts, 8bit or base64, included), so it is
// decoded as UTF-8 and never by that charset, which would garble it. A part served by
// attachments.get keeps its own charset instead: decodeStoredPart reads that one.
export function decodeBase64Url(data: string | null | undefined): string {
  if (!data) return '';
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

// The charset parameter of the part's Content-Type header, unquoted, or undefined when the
// part names none.
export function partCharset(part: MessagePart): string | undefined {
  const contentType = optionalHeader(part.headers, 'Content-Type') ?? '';
  return /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1];
}

// The data attachments.get returns for a part, which is in the charset the part names: UTF-8
// when it names none. A charset TextDecoder does not know is an error with code
// unknown-charset, so the part is reported, never delivered garbled.
export function decodeStoredPart(data: string | null | undefined, charset: string | undefined): string {
  if (!data) return '';
  const bytes = Buffer.from(data, 'base64url');
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset ?? 'utf-8', { ignoreBOM: true });
  } catch {
    throw new GmailRequestError(`unknown charset ${charset}`, { code: 'unknown-charset' });
  }
  return decoder.decode(bytes);
}

export function headerValue(headers: MessageHeader[] | null | undefined, name: string): string {
  return optionalHeader(headers, name) ?? '';
}

// The header's value exactly as the message holds it, or null when the message has no such
// header, so a caller can tell an absent header from an empty one.
export function optionalHeader(headers: MessageHeader[] | null | undefined, name: string): string | null {
  const found = (headers ?? []).find(header => (header.name ?? '').toLowerCase() === name.toLowerCase());
  return found === undefined ? null : found.value ?? '';
}

// A body part in MIME order: inline text already decoded, or a part Gmail defers, whose text
// takes this place once fetched.
type BodySegment = { mimeType: string; text: string } | { deferred: DeferredBody };

function walk(payload: MessagePart | null | undefined, out: ExtractedParts, segments: BodySegment[]): void {
  if (!payload) return;
  const mime = payload.mimeType || '';
  if (payload.body?.attachmentId) {
    const isBody = (mime === 'text/plain' || mime === 'text/html') && !payload.filename;
    if (isBody) {
      const charset = partCharset(payload);
      const deferred: DeferredBody = { mimeType: mime, attachmentId: payload.body.attachmentId, ...(charset === undefined ? {} : { charset }) };
      out.deferredBodies.push(deferred);
      segments.push({ deferred });
    } else {
      out.attachments.push({
        filename: payload.filename || '',
        mimeType: mime,
        size: payload.body.size || 0,
        attachmentId: payload.body.attachmentId,
      });
    }
  } else if (typeof payload.body?.data === 'string' && payload.filename) {
    // A named part's data is its content: "" is a zero-byte file, still an attachment.
    out.attachments.push({
      filename: payload.filename,
      mimeType: mime,
      size: payload.body.size || 0,
      inlineBase64: payload.body.data,
    });
  } else if ((mime === 'text/plain' || mime === 'text/html') && payload.body?.data) {
    const text = decodeBase64Url(payload.body.data);
    if (mime === 'text/plain') out.text += text;
    else out.html += text;
    segments.push({ mimeType: mime, text });
  }
  for (const part of payload.parts || []) walk(part, out, segments);
}

function extractWithSegments(payload: MessagePart | null | undefined): { parts: ExtractedParts; segments: BodySegment[] } {
  const parts: ExtractedParts = { text: '', html: '', attachments: [], deferredBodies: [] };
  const segments: BodySegment[] = [];
  walk(payload, parts, segments);
  return { parts, segments };
}

export function extractMessageParts(payload: MessagePart | null | undefined): ExtractedParts {
  return extractWithSegments(payload).parts;
}

// The parts of one type joined in MIME order, each deferred part by its fetched text and a part
// that could not be fetched left out.
function joinInOrder(segments: BodySegment[], mimeType: string, fetched: Map<DeferredBody, string>): string {
  return segments
    .map(segment => 'deferred' in segment
      ? (segment.deferred.mimeType === mimeType ? fetched.get(segment.deferred) ?? '' : '')
      : (segment.mimeType === mimeType ? segment.text : ''))
    .join('');
}

// Whether the payload holds a text/html body part by walk's rule: a named text/html part is an
// attached file, not the message's HTML. An HTML part with no data is present and empty.
function hasHtmlPart(payload: MessagePart | null | undefined): boolean {
  if (!payload) return false;
  if (payload.mimeType === 'text/html' && !payload.filename) return true;
  return (payload.parts ?? []).some(hasHtmlPart);
}

// What became of each deferred body part, by its attachmentId: its decoded text, or the code of
// the failure that left it out. Read from the one fetch resolveMessageBody makes of each part.
interface DeferredOutcomes {
  fetched: Map<string, string>;
  failed: Map<string, string>;
}

function alternativesOf(payload: MessagePart | null | undefined, outcomes: DeferredOutcomes): Alternative[] {
  if (!payload) return [];
  const own: Alternative[] = [];
  if (payload.mimeType === 'multipart/alternative') {
    // A container child (multipart/related holding the HTML) offers the parts it holds directly;
    // a child with no subparts (Gmail may give a text part an empty parts list) is itself one.
    const candidates = (payload.parts ?? []).flatMap(child => child.parts?.length ? child.parts : [child]);
    const errors: string[] = [];
    // The unnamed parts of the type joined in MIME order, as the body is; a named one is an
    // attached file. Null when there is none, or when one of them could not be fetched.
    const textOf = (mimeType: string): string | null => {
      const children = candidates.filter(part => part.mimeType === mimeType && !part.filename);
      if (children.length === 0) return null;
      const texts = children.map(child => {
        const attachmentId = child.body?.attachmentId;
        if (!attachmentId) return decodeBase64Url(child.body?.data);
        const failure = outcomes.failed.get(attachmentId);
        if (failure !== undefined) {
          errors.push(failure);
          return null;
        }
        return outcomes.fetched.get(attachmentId) ?? '';
      });
      return texts.includes(null) ? null : texts.join('');
    };
    const plain = textOf('text/plain');
    const html = textOf('text/html');
    own.push({ partId: payload.partId ?? '', plain, html, ...(errors.length === 0 ? {} : { error: errors.join('; ') }) });
  }
  return [...own, ...(payload.parts ?? []).flatMap(part => alternativesOf(part, outcomes))];
}

function htmlBodyFields(payload: MessagePart | null | undefined, html: string, failures: BodyFailure[]): HtmlBodyFields {
  const htmlFailures = failures.filter(failure => failure.mimeType === 'text/html');
  if (htmlFailures.length > 0) {
    return { htmlBody: null, htmlBodyError: htmlFailures.map(failure => failure.code).join('; ') };
  }
  return { htmlBody: hasHtmlPart(payload) ? html : null };
}

// html-to-text's options for every body converted from HTML. The whole input is converted, not
// only its <body>, since a message's HTML parts arrive joined and a part after the first one's
// <body> is still body. Lines are not wrapped; a link reads `text [href]`; the title, images,
// style and script are dropped, but not the rest of <head>, which holds the body's content when
// a sender leaves out </head> and <body>; headings keep their case; each table cell is a line of its own, so
// adjacent values stay apart. A no-break space is whitespace, so it collapses like a space. The
// input length limit is lifted, since the library would otherwise cut a long part short with
// only a note on stderr.
const HTML_TO_TEXT_OPTIONS: HtmlToTextOptions = {
  wordwrap: false,
  whitespaceCharacters: ' \t\r\n\f​ ',
  baseElements: { selectors: [] },
  limits: { maxInputLength: Number.POSITIVE_INFINITY },
  selectors: [
    ...(['title', 'img'] as const).map(selector => ({ selector, format: 'skip' })),
    ...(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const).map(selector => ({ selector, options: { uppercase: false } })),
    { selector: 'table', format: 'block' },
    ...(['tr', 'td', 'th'] as const).map(selector => ({ selector, format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } })),
  ],
};

export function htmlToText(html: string): string {
  return convert(html, HTML_TO_TEXT_OPTIONS);
}

export async function resolveMessageBody(
  gmail: gmail_v1.Gmail,
  messageId: string,
  payload: MessagePart | null | undefined,
  retry: GmailRetryOptions = {},
): Promise<ResolvedBody> {
  const { parts, segments } = extractWithSegments(payload);
  const failures: BodyFailure[] = [];
  const fetched = new Map<DeferredBody, string>();
  const outcomes: DeferredOutcomes = { fetched: new Map(), failed: new Map() };

  for (const deferred of parts.deferredBodies) {
    let data: string | null | undefined;
    try {
      const response = await withGmailRetry(() => gmail.users.messages.attachments.get({
        userId: 'me',
        messageId,
        id: deferred.attachmentId,
      }), retry);
      data = response.data.data;
    } catch (error) {
      if (isAuthError(error)) {
        throw error;
      }
      const code = `body-part-fetch: ${failureCode(error)}`;
      failures.push({
        code,
        error: toGmailRequestError(error),
        attempts: retryAttempts(error),
        mimeType: deferred.mimeType,
      });
      outcomes.failed.set(deferred.attachmentId, code);
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeStoredPart(data, deferred.charset);
    } catch (error) {
      const code = `body-part-charset: ${deferred.charset}`;
      failures.push({
        code,
        error: toGmailRequestError(error),
        attempts: 1,
        mimeType: deferred.mimeType,
      });
      outcomes.failed.set(deferred.attachmentId, code);
      continue;
    }
    fetched.set(deferred, decoded);
    outcomes.fetched.set(deferred.attachmentId, decoded);
  }
  parts.text = joinInOrder(segments, 'text/plain', fetched);
  parts.html = joinInOrder(segments, 'text/html', fetched);

  const bodySource = bodySourceOf(parts.text, parts.html);
  const body = bodySource === 'text' ? parts.text.trim() : htmlToText(parts.html);
  const plainFailures = failures.filter(failure => failure.mimeType === 'text/plain');
  return {
    ...parts,
    body,
    bodySource,
    failures,
    alternatives: alternativesOf(payload, outcomes),
    ...htmlBodyFields(payload, parts.html, failures),
    ...(plainFailures.length === 0 ? {} : { plainBodyError: plainFailures.map(failure => failure.code).join('; ') }),
  };
}
