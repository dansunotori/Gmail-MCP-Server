# Gmail CLI — Specification

Seventeen command-line tools, each exposing an existing MCP tool with the same semantics and
nothing more, installed as bins of the package. Scripts (and Claude sessions) can then search,
read messages and threads, list threads, labels and filters, page through message IDs and the
history of added messages, download attachments and messages, read attachment text, fetch a
window of Gmail and save a draft without an MCP session.
This document is self-contained and the output contracts below are the requirement.

## Non-negotiables

- JSON on stdout on success; diagnostics and progress on stderr; on failure stdout stays empty and
  the process exits non-zero. Scripts rely on `JSON.parse(stdout)`.
- `--output`/`-o <file>` writes the JSON to the file instead of stdout. A file the command writes
  or relies on (the saved credentials, the OAuth keys, including `gcp-oauth.keys.json` in the
  current directory, the downloaded attachment or email, or the batch
  output directory, manifest, window metadata and `messages/`) is refused as a usage error before
  anything is fetched or written, however the path is spelt, including through a symlink whose
  target does not exist yet. The path is resolved as the operating system resolves it, left to
  right, so a symlink is followed before a later `..` (`link/../x` is beside the link's target,
  not beside the link); the JSON is written to that resolved file; and on macOS and Windows,
  whose disks are case-insensitive by default, capitalisation is ignored. An existing output file
  is also compared by identity (device and inode) with every existing reserved file, including
  each file under `messages/`, so a hard link to one is refused too.
- `--auth` signs in (the server's OAuth flow) and exits; `--help`/`-h` shows help with one example
  per flag.
- A command whose section below names help sections has them in its `--help`, after the examples
  and notes and before the output and exit-code lines: a `Result fields:` section naming every
  field of the JSON a run prints, a `Result fields of <file>:` section for each file its section
  names one for, and a `Result fields of --auth:` section for the JSON `--auth` prints. Each field is one line, `  name (type): meaning`, at a two-space indent:
  - `name[].field` names a field of an array's items, and `name.field` a field of an object;
  - the type is JSON kinds joined by ` or `, with `array of <kind>` for an array;
  - the meaning starts by saying when the field is present (`Always:`, or the condition) and says
    when it is null.

  A wrapped meaning continues on lines indented six spaces, which name no field, and a blank line
  ends the section. The sections come from the `result` entry of the command's spec
  (`src/cli/commands.ts`); `renderHelp` (`src/cli/common.ts`) adds the `--auth` section to every
  command that has one. `readResultSections` (`src/cli/common.ts`) reads the sections back from a
  help text, each named by its heading without the colon, a wrapped meaning's continuation lines
  joined to it with a space; `src/cli/commands.test.ts` and `npm run --silent help:fields --
  <command> [<field>]` (`scripts/help-fields.mjs`) both use it. The script imports `COMMANDS` and
  the reader from `dist`, refuses with exit 2, before running anything, a name `COMMANDS` does not
  hold, runs the build's `dist/cli/<command>.js --help` with node, and prints `{section: {field: {type, meaning}}}`, or with
  `<field>` `{section: {type, meaning}}` for each section that has it, exiting 1 and naming each
  section it read when none does.
- Same semantics as the MCP tool: the CLI calls the same core function the server calls, so the
  Gmail calls, defaults, guards and retry policy cannot drift apart.
- Reuse the existing OAuth machinery: `~/.gmail-mcp/gcp-oauth.keys.json` +
  `~/.gmail-mcp/credentials.json` (or `GMAIL_OAUTH_PATH` / `GMAIL_CREDENTIALS_PATH`), including the
  persisted `refresh_token` handling in `loadCredentials()`. A tool the saved scopes do not grant is
  refused with the server's own message.
- Do not change MCP server behaviour.
- Sending mail stays out of scope: no CLI sends, replies, forwards, labels, trashes or modifies a
  message, and none creates, changes or deletes a label or filter. `gmail-create-draft` saves a
  draft and never sends it.

## Commands and bin entries

| bin | MCP tool |
|-|-|
| `gmail-search` | `search_emails` |
| `gmail-get-message` | `read_email` |
| `gmail-download-attachment` | `download_attachment` |
| `gmail-get-attachment-text` | `get_attachment_text` |
| `gmail-batch-fetch-window` | `batch_fetch_window` |
| `gmail-create-draft` | `draft_email` |
| `gmail-get-thread` | `get_thread` |
| `gmail-get-inbox-with-threads` | `get_inbox_with_threads` |
| `gmail-download-email` | `download_email` |
| `gmail-list-inbox-threads` | `list_inbox_threads` |
| `gmail-get-profile` | `get_gmail_profile` |
| `gmail-list-message-ids` | `list_gmail_message_ids` |
| `gmail-list-added-history` | `list_gmail_added_history` |
| `gmail-batch-get-index-metadata` | `batch_get_gmail_index_metadata` |
| `gmail-list-labels` | `list_email_labels` |
| `gmail-list-filters` | `list_filters` |
| `gmail-get-filter` | `get_filter` |

Names are prefixed `gmail-` so that they cannot clash with generic mail CLIs a user may already
have installed globally.

Install with `npm run install-cli`: it builds, then symlinks every `bin` of `package.json` into
`~/.local/bin`, which is on `PATH` whatever Node version is active. It replaces only links that
already point into this checkout and reports any other entry of the same name. Never `npm link` or
`npm install -g`: those install into one Node version's directory and vanish with it.

### gmail-search

Help sections: `Result fields:` and `Result fields of --auth:`.

```
gmail-search '<gmail query>' [--max-results N] [-o <file>]
```

Exposes `search_emails`: `messages.list` with the query and `maxResults` (default 10), then one
metadata fetch per message. Prints the tool's listing as JSON, with ids exactly as Gmail returns
them:

```json
{
  "query": "from:billing@example.com",
  "count": 1,
  "messages": [
    { "id": "1991f2ab34cd56ef", "subject": "Invoice #123", "from": "Billing <billing@example.com>", "date": "Mon, 07 Sep 2026 14:00:00 +0000" }
  ]
}
```

`subject`, `from` and `date` are the headers as the tool prints them (`date` is the RFC Date
header); a missing header is `""`. A query that starts with `-` goes after `--`.

### gmail-get-message

Help sections: `Result fields:` and `Result fields of --auth:`.

```
gmail-get-message <message_id> [--format text|markdown] [-o <file>]
```

Exposes `read_email` (`messages.get` with `format: 'full'`). Prints:

```json
{
  "id": "1991f2ab34cd56ef",
  "threadId": "1991f2ab34cd56ef",
  "subject": "Invoice #123",
  "from": "Billing <billing@example.com>",
  "to": "me@example.com",
  "cc": "",
  "date": "Mon, 07 Sep 2026 14:00:00 +0000",
  "messageIdHeader": "<CAB123@mail.example.com>",
  "labels": ["INBOX", "UNREAD"],
  "body": "Please find attached…",
  "bodySource": "text",
  "htmlBody": "<p>Please find attached…</p>",
  "alternatives": [
    { "partId": "0", "plain": "Please find attached…", "html": "<p>Please find attached…</p>" }
  ],
  "attachments": [
    { "id": "ANGjdJ...", "filename": "invoice.pdf", "mimeType": "application/pdf", "size": 123456 }
  ]
}
```

`body` is the tool's body: the plain-text part with the whitespace around it trimmed; the HTML
part as it is, markup included, when there is no plain part (`bodySource` `html`); or the HTML
part converted to text when the plain
part is only a stub (`bodySource` `html-over-stub`), each part fetched when Gmail defers it, as
`gmail-batch-fetch-window` fetches it; when the plain part's fetch fails, the body is chosen
without it and `plainBodyError` gives the reason, which no other message carries. `body` is never
cut short: no size limit applies, so it holds all the text of the part it comes from, with
malformed bytes decoded as U+FFFD; a deferred part whose fetch still fails after its retries, or
whose charset the decoder does not know, is left out and named in `plainBodyError` or
`htmlBodyError`, and a sign-in failure fails the whole command instead. `htmlBody` is
the `text/html` part as
delivered, markup included, whatever `body` is, fetched when Gmail defers it, and `null` when the
message has no HTML part; when that fetch fails, `htmlBody` is `null` and `htmlBodyError` gives the
reason. It is the `htmlBody` that `gmail-batch-fetch-window` writes for the same message, and it
does not change with `--format`. `alternatives` holds one item `{partId, plain, html}` per
`multipart/alternative` node, in MIME order, a nested node being an item of its own: `partId` is
the node's MIME part identifier (`""` for the root node), `plain` the text of its unnamed
`text/plain` child and `html` the markup of its unnamed `text/html` child as delivered, each `null`
when it has none; a container child (`multipart/related` holding the HTML) gives the unnamed text
parts it holds directly, several of one type joined in MIME order. A deferred child that cannot be
fetched or decoded leaves its `plain` or `html` `null` and gives the item `error`
(`body-part-fetch: <code>`, `<code>` being the HTTP status, network error code or error name, or
`body-part-charset: <charset>`); an unnamed HTML part outside the
node is in no item (`htmlBody` joins it with the other HTML parts, or is `null` when one of them
cannot be read), and `alternatives` is `[]` for a message with no such node.
It is the `alternatives` that `gmail-batch-fetch-window` writes for the same message, and it does
not change with `--format`. `messageIdHeader` is the RFC 822 `Message-ID` header, or `null`. A message with a
`text/calendar` part also carries `calendarMethod` and, for a reply, `calendarReply` `{attendee,
partstat}`, read as `batch_fetch_window` reads them, and `calendarFailures` when the part cannot be
read; other mail carries none of them. With
`--format markdown` the body is the HTML part converted to Markdown (turndown, with `head`, `style`
and `script` removed), or the plain text when the message has no HTML part.

### gmail-download-attachment

Help sections: `Result fields:` and `Result fields of --auth:`.

```
gmail-download-attachment <message_id> <attachment_id> --save-path <dir> [--filename <name>] [-o <file>]
```

Exposes `download_attachment`: same Gmail calls, the same default filename (the attachment's own,
else `attachment-<id>`), the same base-name reduction and path-containment check. Saves the file
and prints:

```json
{ "path": "/tmp/attachments/invoice.pdf", "size": 123456, "mimeType": "application/pdf" }
```

A download the server reports as failed is an error (non-zero exit, empty stdout), whether the
server reports it as an error result or as text.

### gmail-get-attachment-text

Help sections: `Result fields:` and `Result fields of --auth:`.

```
gmail-get-attachment-text <message_id> <attachment_id> [--offset <bytes>] [-o <file>]
```

Exposes `get_attachment_text`. Prints `{name, format, text, truncated, sheets}`, plus `offset`,
`keptBytes`, `totalBytes` and `nextOffset` (UTF-8 bytes) when the text is cut at the 512000-byte
ceiling or `--offset` is given; `--offset` is the tool's `offset`, and passing a cut text's
`nextOffset` returns the next page. An `--offset` that is not a whole number, is past the end of
the text or falls inside a character exits 2. An
attachment that is protected, encrypted, corrupt or unsupported exits 6. `README.md` gives the
formats, the spreadsheet layout and the paging rules.

### gmail-create-draft

Help sections: `Result fields:` and `Result fields of --auth:`.

```
gmail-create-draft --to <addresses> --subject <text> (--body <text> | --body-file <file>) [options] [-o <file>]
```

Exposes `draft_email` through the same compose code, with one option per tool input, and prints
the draft read back from Gmail. It never sends. `gmail-create-draft --help` lists every option.

### gmail-get-thread

```
gmail-get-thread <thread_id> [--format full|metadata|minimal] [-o <file>]
```

Exposes `get_thread` (`threads.get`, format `full` by default) and prints its result:
`{threadId, messageCount, messages}`, each message with `body` and `bodySource` read and chosen
as `gmail-get-message` reads and chooses them, a part Gmail defers fetched, with its
`plainBodyError` when the plain part cannot be fetched, and no body for `minimal`. A message read in `full` also carries `gmail-get-message`'s `htmlBody`: the
`text/html` part as delivered, `null` when the message has no HTML part, and `null` with
`htmlBodyError` giving the reason when the part cannot be fetched; `metadata` and `minimal` carry
no `htmlBody`. A message read in `full` with a `text/calendar` part also carries
`gmail-get-message`'s `calendarMethod`, `calendarReply` and `calendarFailures`, from the same
reader.

### gmail-get-inbox-with-threads

```
gmail-get-inbox-with-threads [--query '<gmail query>'] [--max-results N] [--no-expand-threads] [-o <file>]
```

Exposes `get_inbox_with_threads` with its defaults (`in:inbox`, 50 threads, expanded) and prints
`{resultCount, threads}`, each expanded message with the `htmlBody`, `htmlBodyError`,
`plainBodyError`, `calendarMethod`, `calendarReply` and `calendarFailures` that `gmail-get-thread`
gives it in `full`; `--no-expand-threads` gives each thread as a summary of its latest message
instead of its messages.

### gmail-download-email

```
gmail-download-email <message_id> --save-path <dir> [--format json|eml|txt|html] [-o <file>]
```

Exposes `download_email`: saves `<dir>/<message_id>.<format>` (json by default) and prints the
tool's result, `{status, path, size, messageId, subject, from, date, attachments}`. The json,
txt and html files read the parts as `gmail-get-message` does, a part Gmail defers fetched. The
json file carries `gmail-get-message`'s `htmlBody` and, when the HTML part cannot be fetched,
`htmlBodyError`, `plainBodyError` when the plain part cannot be fetched, and the
`calendarMethod`, `calendarReply` and `calendarFailures` `gmail-get-message` prints, for a message
with a `text/calendar` part. The txt format is an error when the plain part cannot be fetched, or
when the plain part is missing or only a stub and the HTML part it would be made from cannot be
fetched, and the html format when the message has no HTML part or
that part cannot be fetched, each carrying Gmail's status for the exit code. An `--output` naming the file it saves is refused before any Gmail call.

### gmail-list-inbox-threads

```
gmail-list-inbox-threads [--query '<gmail query>'] [--max-results N] [-o <file>]
```

Exposes `list_inbox_threads` with its defaults (`in:inbox`, 50 threads) and prints
`{resultCount, threads}`, each thread `{threadId, snippet, historyId, messageCount,
latestMessage: {from, subject, date}}`. The server and the command share `listInboxThreads`, which
is `getInboxWithThreads` without expanding the threads.

### gmail-get-profile

```
gmail-get-profile [-o <file>]
```

Exposes `get_gmail_profile` and prints `{historyId}`, the mailbox's current history ID.

### gmail-list-message-ids

```
gmail-list-message-ids [--page-token <token>] [--max-results N] [-o <file>]
```

Exposes `list_gmail_message_ids`: one page of message IDs, spam and trash excluded, 500 by default
and at most 500, printed as `{messageIds, nextPageToken}`; `nextPageToken` is absent on the last
page.

### gmail-list-added-history

```
gmail-list-added-history <start_history_id> [--page-token <token>] [--max-results N] [-o <file>]
```

Exposes `list_gmail_added_history` and prints `{status: "ok", messageIds, nextPageToken,
historyId}`, or `{status: "cursor_expired", startHistoryId}` when Gmail no longer keeps history
from that ID (it answers 404), which is a result, not an error.

### gmail-batch-get-index-metadata

```
gmail-batch-get-index-metadata <message_id>... [-o <file>]
```

Exposes `batch_get_gmail_index_metadata` for 1 to 50 message IDs, sent as one Gmail batch request
through the signed-in OAuth client, and prints `{messages: [{id, internalDate, labelIds}],
missingMessageIds}` in the order given. No ID, or more than 50, is a usage error before any
request.

### gmail-list-labels

```
gmail-list-labels [-o <file>]
```

Exposes `list_email_labels` and prints `{count: {total, system, user}, system, user}`, each label
as Gmail returns it.

### gmail-list-filters

```
gmail-list-filters [-o <file>]
```

Exposes `list_filters` and prints `{count, filters: [{id, criteria, action}]}`.

### gmail-get-filter

```
gmail-get-filter <filter_id> [-o <file>]
```

Exposes `get_filter` and prints `{id, criteria, action}`; an unknown ID exits 5 with
`Failed to get filter: Filter with ID "<id>" not found. (…)`.

### gmail-batch-fetch-window

Help sections: `Result fields:`, `Result fields of messages/NNN.json:`, `Result fields of manifest.json:`,
`Result fields of messages/.batch-fetch-window:`, `Result fields of window-metadata.json:` and
`Result fields of --auth:`.

```
gmail-batch-fetch-window --watermark <ISO 8601 with zone> [--until <ISO 8601 with zone>] --output-dir <absolute dir> [--no-cross-check] [--max-messages N] [-o <file>]
```

Exposes `batch_fetch_window` with the same parameters, defaults (`cross_check` true,
`max_messages` 2000), validation and guards: the `messages/` marker check before anything is
deleted, and a truncated run writing nothing. `--until` is the tool's `until`: the end of the
window, inclusive to the millisecond, and the result and the manifest carry it as `until`; an
`--until` without a zone or earlier than `--watermark` exits 2 with nothing on stdout before
anything under the output directory is deleted or written. Prints the tool's result JSON unchanged: `status`,
`listed`, `inWindow`, `belowBoundaryOrExcluded`, `failures` `[{id, error, operation, status,
attempts}]`, `crossCheck` `{status, consistent, unexplainedIds, errors, …}`, `truncated` and the
rest of the tool's result, and leaves `manifest.json`, `window-metadata.json` and `messages/` under
the output directory exactly as the tool writes them. Each message file carries `htmlBody`,
`alternatives` as `gmail-get-message` prints it (a deferred child it cannot fetch giving its item
`error` and one `failures` entry, so the status is `incomplete`),
`htmlBodyError` when the HTML part cannot be fetched, `plainBodyError` when the plain part cannot
be fetched or decoded, and `calendarMethod` and `calendarReply` for
a message with a `text/calendar` part. See `README.md` for the full result contract.

## Shared code

`src/index.ts` runs the MCP server at module load, so the CLIs never import it. The server and the
CLIs share:

- `src/auth.ts`: `loadCredentials()` and the interactive `authenticate()` flow, with progress lines
  through an injected logger (stdout for the server, stderr for the CLIs).
- `src/read-tools.ts`: `searchEmails`, `readEmail`, `downloadAttachment`, `getThread`,
  `getInboxWithThreads`, `listInboxThreads` and `downloadEmail`, each returning
  structured data, plus the formatters that render the exact text the server returns.
- `src/gmail-sync.ts`: `getGmailProfile`, `listGmailMessageIds` and `listGmailAddedHistory`;
  `src/gmail-batch.ts`: `batchGetGmailIndexMetadata`.
- `src/label-manager.ts`: `listLabels`; `src/filter-manager.ts`: `listFilters` and `getFilter`.
- `src/batch-fetch-window.ts`: `batchFetchWindow`.
- `src/attachment-text/`: `getAttachmentText` and the extraction worker.
- `src/compose.ts`: the draft and send logic `draft_email` uses.
- `src/cli/common.ts` (parsing, help, output, exit codes) and `src/cli/commands.ts` (the seventeen
  commands); `src/cli/gmail-*.ts` are the bin entry points.

## Errors and exit codes

| Code | Meaning |
|-:|-|
| 0 | Success |
| 1 | Network/unexpected error |
| 2 | Usage or validation error |
| 3 | Missing/invalid credentials, Gmail auth failure, or a scope the credentials lack (sign in with `--auth`) |
| 4 | Rate limited (Gmail 429, or a 403 with a rate-limit reason) |
| 5 | Message or attachment not found (404) |
| 6 | `gmail-get-attachment-text` only: the attachment is protected, encrypted, corrupt or unsupported |

Never print tokens or full request headers to stderr.

## Tests

- `src/read-tools.test.ts`: the exact text each MCP tool returns, and the download's filename,
  MIME-type and path-traversal handling.
- `src/cli/commands.test.ts`: every command's output shape, flags, defaults, usage errors, exit
  codes, `--help` (one example per flag), `--auth` and `--output` (including a symlink followed
  by `..`, a hard link, and capitalisation on case-insensitive platforms), with a fake Gmail client;
  `gmail-batch-fetch-window` against a temporary directory, including the guard refusal. For each
  command with `Result fields` sections, it runs the command in the cases that give each optional
  field and each kind a field's type names, reads the sections from the command's `--help` output
  as a consumer would, and fails on a field the output or a written file carries that its section
  does not name, a field a section names that no run gives, a kind the field's type does not allow,
  a kind the type names that no run gives, and a field whose meaning starts `Always` missing from
  an object that holds its siblings.
- `src/cli/result-field-docs.test.ts`: each optional message field a command emits is named in
  its help, its MCP tool's description, its README row and its section here; and each command's
  README row and section here name, each as a code span, exactly the `Result fields` headings its
  help prints, none for a command without them or a name that is no command, every row and section
  of a command checked. The documents are parsed as GitHub renders them, by unified with
  `remark-parse` and `remark-gfm`, and read with `mdast-util-to-string`, `unist-util-visit`,
  `unist-util-remove` and `mdast-util-heading-range`, which gives each section; raw
  HTML, comments included, and footnote definitions are dropped, an image's alt text is not read,
  a footnote reference reads as a space, and each table row is cut to its header's cell count. A row is a body row of
  a table headed `Command | MCP tool | Prints` whose first cell opens with a code span naming the
  command; a section runs from a top-level `###` heading of one word to the next heading of level
  three or above; a heading is named by a code span whose content is the heading, outside code
  blocks. The optional fields are checked in each row and section of a command on its own, code
  blocks in the section included. The cases run on small documents the test holds; the real
  documents are checked as they are against the real help, and empty documents against it give a
  gap for every heading and field it names.
- `src/cli/tool-cli-parity.test.ts`: every input of a command's MCP tool has a flag or positional
  (the field in kebab case, `--<field>-file`, the singular for a list, `--no-<field>` for a
  boolean, or one the command's spec maps in `fields`), unless the spec lists it in `inputOnly`
  with a reason; and every example in every command's `--help` parses with the command's own
  parser.
- `src/cli/command-list-parity.test.ts`: `COMMANDS`, `package.json`'s `bin`, the
  `src/cli/gmail-*.ts` entry files, the README's command table and this document's bin table
  name the same commands with the same MCP tools, and both texts count them as `COMMANDS` does.
- `scripts/install-cli.test.ts`: links are created, own links replaced, and a foreign link, a
  regular file or a missing build left alone and reported.
- `scripts/help-fields.test.ts`: `npm run --silent help:fields` on a build the test makes, with a
  `gmail-get-message`, a `gmail-batch-fetch-window` and a `gmail-mcp` on `PATH` that would each
  print a decoy section: a field with its whole meaning, a field in two sections, every section, a
  field no section has with the sections named, and `gmail-mcp` refused.
- The full vitest suite must pass.
- Live: `npm run window:compare -- <output-dir> [--limit N]` (`scripts/window-compare.mjs`) runs
  `gmail-get-message` for each message file a `gmail-batch-fetch-window` run wrote under
  `<output-dir>` (or the first N), and prints one JSON report: counts per `bodySource`, of messages
  with and without `htmlBody` and with `htmlBodyError`, every message whose `bodySource`,
  `htmlBody`, `htmlBodyError`, `plainBodyError`, `alternatives`, `messageIdHeader`, `calendarMethod`, `calendarReply` or `body`
  differs (`body` with surrounding whitespace ignored, and not for an HTML-only message, which the
  two tools deliver differently; `alternatives` only when the message file holds it, so a window
  written without the field is compared on the others), and every read that failed. It exits 0 when every compared
  message agrees, 1 when one differs, and 2 on a usage error or a failed read.
  `scripts/window-compare.test.ts` tests it against fixture windows.
- Live: `npm run live:charset-check` (`scripts/live-charset-check.mjs`) builds, then checks that
  `read_email` decodes a body part by the charset it names however Gmail serves it. It inserts
  one unsent, unlabelled message per case (a 4 MiB windows-1251 message, whose parts Gmail serves
  through `attachments.get` in their own bytes, and a 2 KiB KOI8-R one, whose parts arrive inline
  already in UTF-8; `gmail.modify` scope), records how each part was served, reads the message
  with `readEmail`, and moves it to Bin whatever happens. It prints counts only (length,
  replacement characters, whether each of `text`, the plain part as decoded, and `htmlBody`
  equals what was sent, and any `plainBodyError` or `htmlBodyError`), never message text, and
  exits 0 when every part reads back
  as sent and was served as its case expects, 1 when one did not (a `body-part-charset:` error
  included), and 2 when a Gmail call failed, a part Gmail did not serve (`body-part-fetch:`)
  included.
  `scripts/live-charset-check.test.ts` tests it against a stubbed Gmail, which splits each probe
  with the `@zone-eu/mailsplit` MIME parser and serves its MIME tree as parsed, each part with its
  declared charset and its transfer-decoded bytes, with the real reader.
