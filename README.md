# Gmail MCP Server

A standalone Model Context Protocol (MCP) server for Gmail, installed from source, with command-line tools over the same code. Forked from [ArtyMcLabin/Gmail-MCP-Server](https://github.com/ArtyMcLabin/Gmail-MCP-Server).

[![CI](https://github.com/dansunotori/Gmail-MCP-Server/actions/workflows/ci.yml/badge.svg)](https://github.com/dansunotori/Gmail-MCP-Server/actions/workflows/ci.yml)

![](https://badge.mcpx.dev?type=server 'MCP Server')

## Features

- Send emails with subject, content, attachments and recipients, from any configured Gmail send-as alias with the optional `from` parameter
- Replies set `In-Reply-To` and `References`, so they land in the original thread; `reply_all` builds the To and CC lists from the original, leaving you out
- Drafts: create, update in place (the draft keeps its ID), send (the draft leaves Drafts) and delete
- Download email attachments to the local filesystem, and full emails as json, eml, txt or html files
- Return an attachment's text from PDF, DOCX, XLSX, XLSM, XLS, CSV and text parts
- Thread-level operations: get full threads, list inbox threads, batch-expand threads, modify a whole thread
- HTML emails and multipart messages with both HTML and plain text versions
- Non-ASCII characters in subject lines and email content
- Read email messages by ID, including nested multipart messages, with CC and BCC headers when present
- Attachment listing with filename, type, size and, for an attachment Gmail delivers by ID, its download ID
- Search emails with Gmail's search operators
- Create, update, delete and list labels, system and user-defined
- Mark emails as read or unread, move them between labels, delete them
- Batch operations on multiple emails at once
- Report phishing, singly or in batches
- Structured metadata tools that return message IDs, dates and labels without message content, for building a local index, using Gmail batch requests of up to 50 messages with bounded retries
- `batch_fetch_window` downloads every message received since a timestamp to a local directory, with a manifest and a cross-check
- Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`)
- `--scopes` requests only the permissions you need and hides the tools those scopes do not allow; permanent deletion needs the opt-in `gmail.full` scope
- OAuth2 sign-in with automatic browser launch, for Desktop and Web application credentials; the refresh token is kept across restarts, and the callback port and path come from your callback URL
- Credentials stored once in `~/.gmail-mcp/`

## Installation & Authentication

### Installing from source

```bash
git clone https://github.com/dansunotori/Gmail-MCP-Server.git
cd Gmail-MCP-Server
npm install
npm run build
```

> **Note**: This repository is not published to npm. Run `node dist/index.js auth` from this checkout; `npx ... auth` commands refer to other packages.

### Setting up Google Cloud credentials

1. Create a Google Cloud Project and obtain credentials:

   a. Create a Google Cloud Project:
      - Go to [Google Cloud Console](https://console.cloud.google.com/)
      - Create a new project or select an existing one
      - Enable the Gmail API for your project

   b. Create OAuth 2.0 Credentials:
      - Go to "APIs & Services" > "Credentials"
      - Click "Create Credentials" > "OAuth client ID"
      - Choose either "Desktop app" or "Web application" as application type
      - Give it a name and click "Create"
      - For Web application, add `http://localhost:3000/oauth2callback` to the authorized redirect URIs
      - Download the JSON file of your client's OAuth keys
      - Rename the key file to `gcp-oauth.keys.json`

2. Run Authentication:

   You can authenticate in two ways:

   a. Global Authentication (Recommended):
   ```bash
   # First time: Place gcp-oauth.keys.json in your home directory's .gmail-mcp folder
   mkdir -p ~/.gmail-mcp
   mv gcp-oauth.keys.json ~/.gmail-mcp/

   # Run authentication from anywhere
   node dist/index.js auth
   ```

   b. Local Authentication:
   ```bash
   # Place gcp-oauth.keys.json in your current directory
   # The file will be automatically copied to global config
   node dist/index.js auth
   ```

   The authentication process will:
   - Look for `gcp-oauth.keys.json` in the current directory or `~/.gmail-mcp/`
   - If found in current directory, copy it to `~/.gmail-mcp/`
   - Open your default browser for Google authentication
   - Save credentials as `~/.gmail-mcp/credentials.json`

   > **Note**: 
   > - After successful authentication, credentials are stored globally in `~/.gmail-mcp/` and can be used from any directory
   > - Both Desktop app and Web application credentials are supported
   > - For Web application credentials, make sure to add `http://localhost:3000/oauth2callback` to your authorized redirect URIs

   **Custom callback URL / port:** By default the local OAuth server listens on port `3000` at `/oauth2callback`. If port 3000 is unavailable, or you need a different redirect URI, pass a full callback URL as an argument. The listener automatically binds to the port and path from that URL:

   ```bash
   node dist/index.js auth http://localhost:8080/oauth2callback
   ```

   The URL you pass must exactly match one of the authorized redirect URIs registered in the Google Cloud Console.

3. Configure in Claude Desktop:

```json
{
  "mcpServers": {
    "gmail": {
      "command": "node",
      "args": [
        "/absolute/path/to/Gmail-MCP-Server/dist/index.js"
      ]
    }
  }
}
```

### Docker Support

If you prefer using Docker:

1. Authentication:
```bash
docker run -i --rm \
  --mount type=bind,source=/path/to/gcp-oauth.keys.json,target=/gcp-oauth.keys.json \
  -v mcp-gmail:/gmail-server \
  -e GMAIL_OAUTH_PATH=/gcp-oauth.keys.json \
  -e "GMAIL_CREDENTIALS_PATH=/gmail-server/credentials.json" \
  -p 3000:3000 \
  mcp/gmail auth
```

2. Usage:
```json
{
  "mcpServers": {
    "gmail": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-v",
        "mcp-gmail:/gmail-server",
        "-e",
        "GMAIL_CREDENTIALS_PATH=/gmail-server/credentials.json",
        "mcp/gmail"
      ]
    }
  }
}
```

### Cloud Server Authentication

For hosted environments where the browser cannot reach `localhost` on the server, you can specify a custom callback URL during authentication:

```bash
node dist/index.js auth https://gmail.example.com/oauth2callback
```

#### Setup Instructions for a Hosted Environment

1. **Configure Reverse Proxy:**
   - Expose a port on the host for the authentication listener
   - Configure a reverse proxy to forward traffic from your domain (e.g., `gmail.example.com`) to this port

2. **DNS Configuration:**
   - Add an A record in your DNS settings to resolve your domain to your server's IP address

3. **Google Cloud Platform Setup:**
   - In your Google Cloud Console, add your custom domain callback URL (e.g., `https://gmail.example.com/oauth2callback`) to the authorized redirect URIs list

4. **Run Authentication:**
   ```bash
   node dist/index.js auth https://gmail.example.com/oauth2callback
   ```

5. **Configure in your application:**
   ```json
   {
     "mcpServers": {
       "gmail": {
         "command": "node",
         "args": [
           "/absolute/path/to/Gmail-MCP-Server/dist/index.js"
         ]
       }
     }
   }
   ```

This approach allows authentication flows to work properly in environments where localhost isn't accessible, such as containerized applications or cloud servers.

## OAuth Scopes

You can limit the server's Gmail access by specifying OAuth scopes during authentication. This controls which tools are available to the LLM, reducing the attack surface for sensitive operations.

### Available Scopes

| Scope | Description |
|-------|-------------|
| `gmail.readonly` | Read-only access to emails (search, read, download attachments) |
| `gmail.modify` | Full read/write access to emails (superset of `readonly` - includes sending, modifying, deleting) |
| `gmail.compose` | Create drafts and send emails only |
| `gmail.send` | Send emails only |
| `gmail.labels` | Manage labels only |
| `gmail.settings.basic` | Manage filters and settings |

> **Note**: `gmail.modify` is a superset that includes all read capabilities. You don't need `gmail.readonly` if you have `gmail.modify`.

### Authenticating with Specific Scopes

Use the `--scopes` flag to request only the permissions you need:

```bash
# Read-only access (recommended for safe browsing)
node dist/index.js auth --scopes=gmail.readonly

# Read-only with filter management
node dist/index.js auth --scopes=gmail.readonly,gmail.settings.basic

# Full access (default behavior)
node dist/index.js auth --scopes=gmail.modify,gmail.settings.basic
```

If no `--scopes` flag is provided, the server defaults to `gmail.modify,gmail.settings.basic` for full functionality.

### Scope-to-Tool Mapping

The server automatically filters available tools based on your authorized scopes:

| Tools | Required Scope (any) |
|-------|---------------------|
| `read_email`, `search_emails`, `download_attachment`, `get_attachment_text`, `get_thread`, `list_inbox_threads`, `get_inbox_with_threads`, `download_email`, `get_gmail_profile`, `list_gmail_message_ids`, `list_gmail_added_history`, `batch_get_gmail_index_metadata`, `batch_fetch_window` | `gmail.readonly` or `gmail.modify` |
| `list_email_labels` | `gmail.readonly`, `gmail.modify`, or `gmail.labels` |
| `send_email`, `draft_email`, `reply_all`, `send_draft` | `gmail.modify`, `gmail.compose`, or `gmail.send` |
| `delete_draft`, `update_draft` | `gmail.modify` or `gmail.compose` |
| `modify_email`, `batch_modify_emails`, `modify_thread`, `report_phishing`, `batch_report_phishing` | `gmail.modify` |
| `delete_email`, `batch_delete_emails` | `gmail.full` (`https://mail.google.com/`) |
| `create_label`, `update_label`, `delete_label`, `get_or_create_label` | `gmail.modify` or `gmail.labels` |
| `list_filters`, `get_filter`, `create_filter`, `delete_filter`, `create_filter_from_template` | `gmail.settings.basic` |

`gmail.full` is intentionally separate from the default scopes because it grants permanent-delete capability. Prefer `modify_email` / `batch_modify_emails` for archive, mark-read, label, or inbox cleanup flows; re-authenticate with `--scopes=gmail.full,gmail.settings.basic` only when the assistant should be able to permanently delete mail. `gmail.full` is a superset of the other mail scopes, so that combination keeps every read/send/modify/label tool available (settings scopes remain separate - Gmail's filter endpoints only accept `gmail.settings.*`).

### Re-authenticating

To change your scopes, simply run the auth command again with different scopes. This will replace your existing credentials.

## Claude Code CLI Configuration

To use this MCP server with [Claude Code](https://docs.anthropic.com/en/docs/claude-code), add it to your MCP settings.

### Read-Only Configuration (Recommended for Safe Browsing)

First, authenticate with read-only scope:

```bash
node dist/index.js auth --scopes=gmail.readonly
```

Then add to your Claude Code MCP settings (`~/.claude/mcp_settings.json` or project-level `.mcp.json`):

```json
{
  "mcpServers": {
    "gmail": {
      "command": "npx",
      "args": ["/absolute/path/to/Gmail-MCP-Server/dist/index.js"]
    }
  }
}
```

With a read-only Gmail scope, these 14 tools will be available to Claude. The scope prevents Gmail mutations, but `download_attachment`, `download_email` and `batch_fetch_window` can still write files to paths you provide locally.
- `read_email` - Read email content
- `search_emails` - Search your inbox
- `list_email_labels` - List available labels
- `download_attachment` - Download attachments
- `get_attachment_text` - Read an attachment's text (PDF, Word, spreadsheets, text files)
- `get_thread` - Read every message in a thread
- `list_inbox_threads` - List matching threads
- `get_inbox_with_threads` - List and optionally expand matching threads
- `download_email` - Save an email to a local file
- `get_gmail_profile` - Read the current Gmail history cursor
- `list_gmail_message_ids` - List message IDs, excluding spam and trash
- `list_gmail_added_history` - List message-added events after a history cursor
- `batch_get_gmail_index_metadata` - Fetch ID, internal date, and labels for up to 50 messages
- `batch_fetch_window` - Download every message since a watermark into a local directory with manifest and cross-check

### Full Access Configuration

For full Gmail management capabilities:

```bash
node dist/index.js auth --scopes=gmail.modify,gmail.settings.basic
```

```json
{
  "mcpServers": {
    "gmail": {
      "command": "npx",
      "args": ["/absolute/path/to/Gmail-MCP-Server/dist/index.js"]
    }
  }
}
```

This enables every tool except the two permanent-delete tools, which require the separate `gmail.full` scope.

### Running multiple instances (tool-name prefix)

Some MCP clients dedupe tool entries by their base name across servers, which makes it impossible to run two instances of this server side-by-side (e.g. one for a personal account and one for a shared inbox) - only one instance's tools surface, even though both servers report as connected.

The server accepts an optional `--tool-prefix=<value>` CLI flag (or `GMAIL_MCP_TOOL_PREFIX` env var) that is prepended to every tool name at registration. Default is empty, so tool names have no prefix.

Example: register two instances with distinct prefixes in Claude Code:

```bash
# Personal account
claude mcp add gmail-personal -s user \
  -e GMAIL_CREDENTIALS_PATH=$HOME/.gmail-mcp/credentials-personal.json \
  -- node /absolute/path/to/Gmail-MCP-Server/dist/index.js --tool-prefix=personal_

# Shared inbox
claude mcp add gmail-info -s user \
  -- node /absolute/path/to/Gmail-MCP-Server/dist/index.js --tool-prefix=info_
```

Tools then surface as `mcp__gmail-personal__personal_search_emails`, `mcp__gmail-info__info_search_emails`, etc. - distinct at every layer. The dispatch handler strips the prefix and looks up the resolved name via `getToolByName`; only strips when the result is a known tool (so a prefix value that overlaps a real tool name cannot cause silent mis-dispatch).

The `auth` subcommand runs before the server starts and is unaffected - invoke it without `--tool-prefix`.

## Command-line tools

Seventeen commands expose seventeen MCP tools with the same semantics and nothing more, for scripts that need Gmail without an MCP session. Each calls the same code the server calls. All but one only read Gmail; `gmail-create-draft` saves a draft and never sends it.

| Command | MCP tool | Prints |
|-|-|-|
| `gmail-search '<gmail query>' [--max-results N]` | `search_emails` | `{query, count, messages: [{id, subject, from, date}]}`; help sections `Result fields:` and `Result fields of --auth:` |
| `gmail-get-message <message_id> [--format text\|markdown]` | `read_email` | `{id, threadId, subject, from, to, cc, date, messageIdHeader, labels, body, bodySource, htmlBody, alternatives: [{partId, plain, html, error}], attachments: [{id or inlineBase64, filename, mimeType, size}]}` (`alternatives` as the **Alternatives** paragraph of the result contract gives it; an attachment carries `id` when Gmail delivers it by attachment ID and `inlineBase64`, its data, when it is a named part Gmail delivers inline), plus `htmlBodyError` when the HTML part cannot be fetched, `plainBodyError` when the plain part cannot be fetched, and `calendarMethod`, `calendarReply` and `calendarFailures` for a message with a calendar part; help sections `Result fields:` and `Result fields of --auth:` |
| `gmail-download-attachment <message_id> <attachment_id> --save-path <dir> [--filename <name>]` | `download_attachment` | `{path, size, mimeType}`; help sections `Result fields:` and `Result fields of --auth:` |
| `gmail-get-attachment-text <message_id> <attachment_id> [--offset <bytes>]` | `get_attachment_text` | `{name, format, text, truncated, sheets}`, plus `offset`, `keptBytes`, `totalBytes` and `nextOffset` when the text is cut or `--offset` is given (see [Get attachment text](#get-attachment-text-get_attachment_text)); exits 6 when the file is protected, encrypted, corrupt or unsupported; help sections `Result fields:` and `Result fields of --auth:` |
| `gmail-batch-fetch-window --watermark <ISO 8601 with zone> [--until <ISO 8601 with zone>] --output-dir <absolute dir> [--no-cross-check] [--max-messages N]` | `batch_fetch_window` | the tool's result, unchanged (see the [result contract](#batch_fetch_window-result-contract)), with `until` as given when `--until` bounds the window; each message file carries `htmlBody`, `alternatives` (see **Alternatives** in the result contract), `htmlBodyError` when the HTML part cannot be fetched, `plainBodyError` when the plain part cannot be fetched, and `calendarMethod` and `calendarReply` for a message with a calendar part; help sections `Result fields:`, `Result fields of messages/NNN.json:`, `Result fields of manifest.json:`, `Result fields of messages/.batch-fetch-window:`, `Result fields of window-metadata.json:` and `Result fields of --auth:` |
| `gmail-create-draft --to <addresses> --subject <text> (--body <text> \| --body-file <file>) [options]` | `draft_email` | `{draft_id, message_id, thread_id, to, cc, bcc, subject, attachments: [{name, size}]}`, read back from the saved draft; help sections `Result fields:` and `Result fields of --auth:` |
| `gmail-get-thread <thread_id> [--format full\|metadata\|minimal]` | `get_thread` | `{threadId, messageCount, messages}`, each message with its `body` and `bodySource` (and `plainBodyError` when the plain part cannot be fetched), in `full` format its `htmlBody` (and `htmlBodyError` when the HTML part cannot be fetched), and `calendarMethod`, `calendarReply` and `calendarFailures` for a message with a calendar part |
| `gmail-get-inbox-with-threads [--query '<gmail query>'] [--max-results N] [--no-expand-threads]` | `get_inbox_with_threads` | `{resultCount, threads}`, each thread expanded to its messages as `gmail-get-thread` gives them in `full` format (`htmlBody`, `htmlBodyError`, `plainBodyError`, `calendarMethod`, `calendarReply` and `calendarFailures` included), or, with `--no-expand-threads`, summarised by its latest one |
| `gmail-download-email <message_id> --save-path <dir> [--format json\|eml\|txt\|html]` | `download_email` | `{status, path, size, messageId, subject, from, date, attachments}`, the message saved as `<dir>/<message_id>.<format>`; the json file carries `htmlBody` (and `htmlBodyError` when the HTML part cannot be fetched), `plainBodyError` when the plain part cannot be fetched, and `calendarMethod`, `calendarReply` and `calendarFailures` for a message with a calendar part |
| `gmail-list-inbox-threads [--query '<gmail query>'] [--max-results N]` | `list_inbox_threads` | `{resultCount, threads: [{threadId, snippet, historyId, messageCount, latestMessage: {from, subject, date}}]}` |
| `gmail-get-profile` | `get_gmail_profile` | `{historyId}` |
| `gmail-list-message-ids [--page-token <token>] [--max-results N]` | `list_gmail_message_ids` | `{messageIds, nextPageToken}`, one page of up to 500 IDs, spam and trash excluded |
| `gmail-list-added-history <start_history_id> [--page-token <token>] [--max-results N]` | `list_gmail_added_history` | `{status: "ok", messageIds, nextPageToken, historyId}`, or `{status: "cursor_expired", startHistoryId}` when Gmail no longer keeps history from that ID |
| `gmail-batch-get-index-metadata <message_id>...` | `batch_get_gmail_index_metadata` | `{messages: [{id, internalDate, labelIds}], missingMessageIds}` for 1 to 50 IDs, in the order given |
| `gmail-list-labels` | `list_email_labels` | `{count: {total, system, user}, system, user}`, each label as Gmail returns it |
| `gmail-list-filters` | `list_filters` | `{count, filters: [{id, criteria, action}]}` |
| `gmail-get-filter <filter_id>` | `get_filter` | `{id, criteria, action}` |

`gmail-create-draft` takes one option per `draft_email` input: `--to`, `--cc` and `--bcc` (comma-separated addresses), `--subject`, `--body` or `--body-file`, `--html-body` or `--html-body-file`, `--mime-type text/plain|text/html|multipart/alternative` (without it the type follows the bodies given: an HTML body alone is `text/html`, both bodies `multipart/alternative`), `--attachment <file>` (repeatable), `--inline-image cid=<cid>,path=<file>` (repeatable, needs an HTML body), `--from <send-as address>`, `--thread-id` and `--in-reply-to`. `--input <file>` reads the tool's JSON request, and options override its fields. Body files are read as UTF-8, so no body has to pass through a shell argument. An unknown option, a missing recipient, subject or body, an invalid recipient or `--from` address, `--mime-type text/plain` beside an HTML body, or an attachment, image or body file that cannot be read exits 2 before anything reaches Gmail, and `--output` never replaces one of those input files.

A command whose row above names help sections ends its `--help` with them, before its output and exit-code lines: a `Result fields:` section naming every field of the JSON the command prints, items of arrays and fields of nested objects included, a `Result fields of <file>:` section for each file its row names one for, and a `Result fields of --auth:` section for the JSON `--auth` prints. Each field gets one line, `  name (type): meaning`, at a two-space indent, with `name[].field` for a field of an array's items and `name.field` for a field of an object. The type is JSON kinds joined by ` or `, with `array of <kind>` for an array. The meaning starts by saying when the field is present (`Always:`, or the condition) and says when it is null. A meaning too long for one line continues on lines indented six spaces, which name no field, and a blank line ends the section.

From a checkout with a build (`npm run build`, which `npm run install-cli` below also runs), `npm run --silent help:fields -- <command> [<field>]` runs the build's `dist/cli/<command>.js --help` with node, the file the installed command links to, and prints a command's sections as JSON, `{section: {field: {type, meaning}}}`, each section named by its heading without the colon and a wrapped meaning joined into one line; with `<field>` it prints `{section: {type, meaning}}` for every section that has the field, and exits 1 naming each section it read when none has it. A name that is not one of the commands above is refused with exit 2 before anything runs. `--silent` keeps npm's banner off the JSON.

Every command:

- prints JSON on stdout and diagnostics on stderr; on failure it exits non-zero with nothing on stdout (exit codes: 1 failure, 2 usage error, 3 not signed in or missing scope, 4 Gmail rate limit, 5 not found)
- writes the JSON to a file instead with `--output`/`-o <file>`, refusing a file the command itself writes or relies on (credentials, the downloaded attachment or email, the batch outputs, a draft's input files), however the path is spelt: symlinks and `..` are resolved in the order the operating system resolves them, on macOS and Windows capitalisation is ignored, and a hard link to one of those files is refused too
- signs in with `--auth` (it re-requests the scopes already saved, or the default scopes on first sign-in) and shows help, with one example per flag, with `--help`/`-h`
- uses the server's credentials (`~/.gmail-mcp/`, or `GMAIL_OAUTH_PATH`/`GMAIL_CREDENTIALS_PATH`) and refuses a tool the saved scopes do not grant, as the server does

#### Errors

A failed call, through an MCP tool or a command, reports one line:

```
Failed to <action>: <message> (code <reason>, HTTP <status>; rejected parameter: <name>, ...)
```

- `<action>` names what failed (`search messages`, `get message`, `download attachment`, `fetch window`, …); a command and the MCP tool it exposes name the same action.
- `<message>` is Gmail's message (an HTML error page is replaced by the HTTP status text); `code` is Gmail's error reason, `HTTP` the status, and `rejected parameter` lists every request parameter Gmail named as invalid. Each part appears only when Gmail supplies it, and the parenthesis is left out when none does.
- The text is built from those fields alone: no token, credential or request header appears in it.
- A command prints the line on stderr, with nothing on stdout, and exits with the code above; a usage error appends `; run '<command> --help' for usage` to the same line. An MCP tool returns the line as an error result (`isError: true`), including when the saved scopes do not grant the tool.
- Where a tool adds context (`Filter with ID "…" not found.`, `window listing failed: …`), the parenthesis still carries Gmail's reason and status.
- `batch_modify_emails`, `batch_report_phishing` and `batch_delete_emails` list each message that failed as `- <message id>: <message> (code <reason>, HTTP <status>)` in their result.

For example, `gmail-get-message 0000000000000000` prints `Failed to get message: Requested entity was not found. (code notFound, HTTP 404)` and exits 5.

`gmail-get-message --format markdown` converts the HTML part to Markdown; without an HTML part it prints the plain text. `gmail-download-attachment` treats every failed download as an error. `gmail-batch-fetch-window` has the tool's defaults (`cross_check` true, `max_messages` 2000) and guards: it deletes `messages/` only when that directory carries the marker a previous run wrote, and a window larger than `--max-messages` writes nothing. No command sends, replies, forwards, labels, trashes or modifies a message.

Install them with:

```bash
npm run install-cli
```

This builds the project and symlinks every `bin` in `package.json` into `~/.local/bin`, which must be on your `PATH`. An existing link is replaced only when it already points into this checkout; a link to another checkout or installation, or a file that is not a link, is left alone and reported, and the command then exits non-zero. The links point into this checkout, so they survive switching or removing Node versions; re-run the command after pulling, to rebuild and to link any new command. Do not use `npm link` or `npm install -g`, which install into one Node version's directory.

The full specification is in [docs/gmail-cli-spec.md](docs/gmail-cli-spec.md).

## Available Tools

The server provides the following tools that can be used through Claude Desktop:

Every tool refuses an argument it does not know, at the top level or inside an object argument, instead of ignoring it. The error result names the argument, the one it most likely meant and the accepted ones, for example `Unknown argument: message_id (use messageId instead). Accepted arguments: messageId`. `gmail-create-draft --input` refuses an unknown field in the same words.

### Structured metadata tools

These tools return structured metadata only, so a client can build and maintain its own local index without receiving message content:

| Tool | Input | Structured output |
|-|-|-|
| `get_gmail_profile` | `{}` | Gmail `historyId` |
| `list_gmail_message_ids` | Optional `pageToken`; `maxResults` from 1 to 500 | Message IDs and optional next-page token; spam and trash are excluded |
| `list_gmail_added_history` | `startHistoryId`; optional `pageToken`; `maxResults` from 1 to 500 | Added message IDs, next-page token, and current history ID, or an explicit expired-cursor result |
| `batch_get_gmail_index_metadata` | 1 to 50 `messageIds` | Each message's ID, Gmail `internalDate`, and label IDs, plus IDs deleted before retrieval |
| `batch_fetch_window` | `watermark` (ISO 8601 with zone); optional `until` (ISO 8601 with zone, not before `watermark`); `output_dir` (absolute); optional `max_messages` (default 2000); optional `cross_check` (default true) | Status (`ok`, `incomplete`, `truncated`), counts, failures, cross-check summary and a triage list; writes `messages/NNN.json`, `manifest.json` and `window-metadata.json` under `output_dir` (nothing when `truncated`) |

The first four tools never request or return subjects, addresses, snippets, headers, bodies, attachments, or raw message content. Metadata batches retry only Gmail HTTP 429 and 5xx responses, with a maximum of three attempts. `batch_fetch_window` is the exception: it downloads full messages to disk and returns only headers in its triage lines. On every run that is not truncated it deletes and recreates `messages/` and overwrites the two JSON files under `output_dir`; a truncated result (listing above `max_messages`) writes nothing and leaves any earlier outputs in place, so check `truncated` before trusting the files. It touches nothing else in `output_dir` and reports `readOnlyHint: false` because of those writes.

#### `batch_fetch_window` result contract

**Retry policy.** Every Gmail call the tool makes (`getProfile`, `messages.list` for the window and for each cross-check query, `messages.get`, `attachments.get`) is retried on HTTP 429, on any 5xx, on a 403 whose reason is a Gmail rate limit, and on network errors (connection reset, refused or aborted, timeout, DNS failure, host or network unreachable), up to 5 attempts per call with exponential full-jitter backoff starting at a 500 ms ceiling and capped at 30 s; a `Retry-After` header is honoured up to the same cap. Any other 4xx (400, 401, non-rate-limit 403, 404, …) is not retried. A call that succeeds on a later attempt produces exactly the result it would have on the first.

**Guard.** Checked before anything is deleted or written: `messages/` under `output_dir` may be deleted only if it is absent, empty, or holds the `.batch-fetch-window` marker file the tool writes into `messages/` on every run and nothing but regular files named `NNN.json` (three or more digits) or `.publish-*`. Anything else — a missing marker, an unknown name, a subdirectory, a symlink, or `messages/` being a file — makes the call fail with an error naming the offending entry, and nothing is deleted or written. The marker is the tool's own record; nothing else should read or write it.

**When the call fails.** The result is an MCP error (`isError: true`) and nothing under `output_dir` changes. Every Gmail call — the profile lookup, every window-listing page, every `messages.get` and `attachments.get`, and the cross-check listings — completes before the tool deletes or writes anything, so invalid input, a listing page that still fails after its retries (the error text names the query, the 1-based page and the final status, e.g. `window listing failed: query "after:… -in:spam -in:trash" page 2 status 503 after 5 attempts`), an authentication failure (401, or a 403 that is not a rate limit) on any call, and a guard refusal all leave the previous outputs byte-for-byte intact. A window whose listing is incomplete is never written. Only after all of that does the tool delete `manifest.json`, `window-metadata.json` and `messages/` and write the new run, publishing the two JSON files last and atomically; from that point only a local file-system error can interrupt it, in which case `messages/` holds the marker and the new message files and a rerun replaces that state.

**Result fields.** The manifest's top level carries the same fields except `status` and `triage`, and adds `messages[]`:

| Field | Type | Meaning |
|-|-|-|
| `status` | `"ok"` \| `"incomplete"` \| `"truncated"` | `ok`: no failures and the cross-check is consistent or skipped. `incomplete`: at least one `failures` entry, or `crossCheck.status` is `inconsistent` or `failed`; files are still written. `truncated`: the listing exceeded `max_messages`; nothing written. Truncation takes precedence: a truncated result can carry `failures` (a bounded window's date lookups, which run before the cap is checked), so check `truncated` before reading the files. |
| `checkedAt` | string | ISO 8601 UTC instant stamped just before the files are published. |
| `emailAddress` | string | Address of the mailbox. |
| `watermark`, `boundaryMs` | string, integer | The input watermark and its epoch milliseconds; the window is inclusive of that instant. |
| `until` | string | The input end instant as given, present only when the call gave one; the window is inclusive of that instant to the millisecond. Without it the window is open-ended: a message that arrives while the call runs can be listed and written, so give `until` for a fixed cutoff. |
| `query` | string | The window query issued, `after:<epoch-1> -in:spam -in:trash`, or with an end instant `after:<epoch-1> before:<end second+1> -in:spam -in:trash`. |
| `pages`, `listed` | integer | Window listing pages fetched and distinct IDs listed. With an end instant, `listed` leaves out the messages of the watermark's second dated before the watermark and of the end's second dated after the end: when the listing is not empty, the window's interior (`after:<watermark second+1> before:<end second-1> in:anywhere`, seconds strictly inside the window however Gmail reads the bounds, every label included) is listed too, and each listed message it does not hold, for whatever reason, is dated by a `metadata` fetch of `id` and `internalDate` alone before any download, so `max_messages` and the download count only messages known to be in the bounded window. A listed message whose date lookup fails is left out of the window too (not listed, counted or downloaded), and the lookup is a `failures` entry with `operation` `"messages.get"` and the calls it made (`status` `"no-internal-date"` when Gmail returns no date), so the window is `incomplete` unless it is `truncated`; the cross-check never drops it by date, so it is in `unexplainedIds` when `in:anywhere` returns it and neither spam nor trash holds it; a window, bounded or not, writes no message whose full fetch carries no usable date (missing or `null`) either, recording it the same way. |
| `listingComplete` | boolean | Always `true` in a returned result: an incomplete listing fails the call instead. |
| `maxMessages`, `truncated` | integer, boolean | The cap and whether `listed` exceeded it. |
| `inWindow` | integer | Messages written to `messages/`. |
| `belowBoundaryOrExcluded` | integer | Listed messages skipped once downloaded because `internalDate` precedes the watermark or follows the end instant, or they carry `SPAM` or `TRASH`. |
| `failures` | array | One entry per call given up on after retries, see below. Empty when none. |
| `crossCheck` | object | Always present, see below. |
| `triage` | string[] | `"<file> | <from> | <subject> | <dateHeader> | <n> att"` per written message, in file order. |

**Message-ID.** Each message file and each manifest `messages[]` entry carries `messageIdHeader`: the RFC 822 `Message-ID` header exactly as the message holds it, or `null` when it has none. Two entries with different `id` and the same `messageIdHeader` are one message held twice, such as the sent and received copies of a self-addressed message. `read_email` prints the same value on its `Message-ID:` line (`(none)` when absent) and `gmail-get-message` returns it as `messageIdHeader`.

**Body.** Each message file carries `body` and `bodySource`. `bodySource` is `text` when the body is the plain-text part, `html` when the message has no plain part and the body is its HTML part converted to text, and `html-over-stub` when the plain part is only a stub pointing at the HTML part ("This is an HTML message…", "Your email client doesn't support HTML…", "Plain text version not available", "view it in your browser") and the body is the HTML part converted to text instead. A stub is a plain part of at most 400 characters that matches one of the stub phrasings kept in `src/message-body.ts`. The conversion to text is the `html-to-text` library's, without line wrapping: a `<br>` is a line break, a paragraph or heading is set off by a blank line, a heading keeps its case, a link reads `text [href]`, each table cell is a line of its own, every joined HTML part is converted, the title, images, style and script are dropped, character references are decoded once each, and a no-break space collapses like any other space. `docs/gmail-batch-fetch-spec.md` gives the options. `read_email` and `gmail-get-message` read the parts with the window fetch's reader, fetching a plain or HTML part Gmail defers once for both `body` and `htmlBody`, choose the body by the same rule (for an HTML-only message they keep the HTML itself), report `bodySource` (`gmail-get-message` as a field, `read_email` as a note line), and convert the HTML of a stubbed message to text the same way. `gmail-get-message --format markdown` converts the HTML part whenever there is one and then reports `html`, or `html-over-stub` when the plain part is a stub. `get_thread` and `get_inbox_with_threads` choose each message's body as `read_email` does and report its `bodySource`. `download_email` writes the plain part, or the HTML part converted to text when there is no plain part or the plain part is a stub, in its txt file and as `body.text` with `bodySource` in its json file, which also keeps both parts as `body.plain` and `body.html`. When a plain part Gmail defers cannot be fetched, the body is chosen without it and the reason is given: as `plainBodyError` on the message in `gmail-get-message`, `get_thread`, `get_inbox_with_threads`, their commands and the json file of `download_email`, as a note line before the body in `read_email`, and as `plainBodyError` in the window fetch's message file beside its `failures` entry; `download_email`'s txt format is then an error carrying Gmail's status, as it is when the plain part is missing or only a stub and the HTML part the text would be made from cannot be fetched. No tool cuts `body` short: no size limit applies, so `body` holds all the text of the part it comes from (the window fetch trims the whitespace around a plain part), with malformed bytes decoded as U+FFFD. A deferred part whose fetch still fails after its retries, or whose charset the decoder does not know, is left out and named in `plainBodyError` or `htmlBodyError`, in the window fetch also in `failures` with the window's status `incomplete`; a sign-in failure fails the whole call instead. A `text/plain` or `text/html` part with no filename is part of the body even when Gmail defers it, never an attachment: the window fetch, `read_email`, `get_thread`, `get_inbox_with_threads`, `download_email` and their commands list the other parts Gmail delivers by attachment ID as attachments, and the window fetch, `read_email` and `gmail-get-message` also list each named part Gmail delivers inline.

**HTML part.** Each message file, `read_email`, `gmail-get-message`, each message `get_thread`, `get_inbox_with_threads` with expanded threads and their commands read in `full` format, and the json file of `download_email` and `gmail-download-email` also deliver the message's `text/html` part as `htmlBody`, whatever `body` is, so a message whose plain part is full but stale (a sender that repeats last year's reminder in the text part under every new subject) still delivers its real content. `htmlBody` is the part as delivered, markup included, with a part Gmail defers fetched and decoded by the charset its `Content-Type` names (Gmail serves a deferred part in that charset, and an inline one already in UTF-8; a charset the decoder does not know is reported as `body-part-charset: <charset>`, never delivered garbled, and the same holds for a deferred plain part); it is `null` when the message has no HTML part, and a `text/html` part with a filename is an attachment, not the HTML part. When the HTML part cannot be fetched, `htmlBody` is `null` and `htmlBodyError` gives the `body-part-fetch:` reason (in the window fetch also a `failures` entry); no other message carries `htmlBodyError`. `body` and `bodySource` do not depend on it. `read_email` prints the part after the body and attachments, before only the `Alternative part` sections of **Alternatives**, as an `HTML part:` section, `HTML part: none` or `HTML part not read: <reason>`; `gmail-get-message` returns the same `htmlBody` with either `--format`. A thread read in `metadata` or `minimal` format has no parts to read it from and carries no `htmlBody`, and `download_email`'s html format is an error when the HTML part cannot be fetched. Every one of these tools gives the same `htmlBody` for the same message.

**Alternatives.** `htmlBody` joins every unnamed `text/html` part of the message, so it cannot say which HTML is the sender's other rendering of which plain text. Each message file, `read_email` and `gmail-get-message` therefore also deliver `alternatives`: one item `{partId, plain, html}` per `multipart/alternative` node of the MIME tree, in MIME order, a nested node being an item of its own. `partId` is the node's MIME part identifier as Gmail gives it (`""` for the root node, `"0"`, `"1.0"` and so on below it). `plain` is the text of the node's unnamed `text/plain` child and `html` the markup of its unnamed `text/html` child as delivered, each decoded as `htmlBody` is and `null` when the node has no such child. A child that is itself a container (`multipart/related` holding the HTML and its images, or `multipart/mixed` holding HTML split around an attachment) gives the unnamed `text/plain` or `text/html` parts it holds directly, several of one type joined in MIME order, so a nested `multipart/alternative` child also gives its parts to the node above it. A text part with a filename is an attachment and in no item, and an unnamed HTML part outside the node (one forwarded inside a `multipart/mixed`) is in no item; `htmlBody` joins it with the message's other HTML parts, or is `null` when one of them cannot be read. When a child is deferred and cannot be fetched or decoded, its `plain` or `html` is `null` and the item carries `error` with the same `body-part-fetch: <code>` (`<code>` being the HTTP status, network error code or error name) or `body-part-charset: <charset>` code as `htmlBodyError` or `plainBodyError`; no other item carries `error`, and each part is fetched once, so in the window fetch it is one `failures` entry and the status is `incomplete`. A message with no `multipart/alternative` node has `alternatives: []`. `body`, `bodySource`, `htmlBody` and `htmlBodyError` do not depend on it. `read_email` prints each item after the HTML part as an `Alternative part "<partId>":` section with `Not read: <reason>` when it carries an error, then `Plain:` and `HTML:` with the text or `none`, and prints no such section for a message without a node; `gmail-get-message` returns the same `alternatives` with either `--format`.

**Calendar.** A message with a `text/calendar` part (an invitation, a cancellation, an attendee's reply) carries `calendarMethod`, the part's `METHOD` (`REQUEST`, `CANCEL`, `REPLY`, `PUBLISH`, …), and for a `REPLY` also `calendarReply: { "attendee": "<address>", "partstat": "<PARTSTAT>" }` (`ACCEPTED`, `DECLINED`, `TENTATIVE`, `DELEGATED`, …), all read from the part itself, inline or stored as an attachment such as `invite.ics`. The attendee is the one who replied: the reply's only attendee (one address repeated across the components of a recurring event is one attendee); in a delegation reply that lists both parties, the one attendee who answered (any `PARTSTAT` but `NEEDS-ACTION` and `DELEGATED`, so the delegate once they accept or decline), or when nobody has answered yet, the delegator. Their `PARTSTAT` is taken from the event's master component, not from a single changed occurrence. A message without such a part carries neither field. A calendar part that cannot be fetched or parsed (no `METHOD`, or a `REPLY` without an `ATTENDEE`, without a `PARTSTAT`, or with several attendees and no single replier) is a `failures` entry with `operation` `"calendar-part"`; another calendar part in the same message that parses still supplies the fields. `read_email` and `gmail-get-message` read the part the same way: `gmail-get-message` returns `calendarMethod`, `calendarReply` and, for a part it cannot read, `calendarFailures` (one code each), and `read_email` prints them as `Calendar:`, `Calendar reply:` and `Calendar part not read:` lines after `Date:`. `get_thread`, `get_inbox_with_threads` with expanded threads, their commands and the json file of `download_email` and `gmail-download-email` carry the same three fields on each message read in full; a thread read in `metadata` or `minimal` format has no parts to read them from.

**`failures[]` entry** — `{ id, error, operation, status, attempts }`:

- `id`: the message ID (a listed message, or with an end instant a message the cross-check's own listings found and dated), or `cross-check:<query>` for a cross-check listing.
- `error`: the failure string: the HTTP status (`"503"`), the network code (`"ECONNRESET"`) or the error name, prefixed `body-part-fetch: ` for a body part and `calendar-part-fetch: ` for a calendar part; `body-part-charset: <charset>` or `calendar-part-charset: <charset>` for a stored part in a charset the decoder does not know; `calendar-part: <reason>` for a calendar part that could not be parsed; `no internalDate` for a message Gmail answered without a usable date (see `status`).
- `operation`: `"messages.get"`, `"body-part-fetch"`, `"calendar-part"` or `"cross-check"`.
- `status`: the numeric HTTP status, the network code or error name as a string, `"unparseable"` for a calendar part that could not be parsed, or `"no-internal-date"` when Gmail answered a full fetch in any window, or a bounded window's date lookup, without a usable `internalDate` (the call succeeded; the date is what is missing).
- `attempts`: calls made before giving up (1 when the error was not retryable, otherwise up to 5).

```json
{ "id": "18f3c2a9e0b1d4f7", "error": "503", "operation": "messages.get", "status": 503, "attempts": 5 }
```

**`crossCheck`** — always present, never `null`:

- With an end instant the three listings carry the window's own `after:` and `before:` bounds, and every ID of the three that the interior listing (see `listed`; the check lists it itself when the window was empty) does not hold is dated as `listed` describes: one dated outside the window, or dated so earlier in the call, leaves all three listings, their counts and `unexplainedIds`, and one whose date lookup failed stays, so it can still be unexplained, beside its `failures` entry. When the check's own interior listing fails, the check is `failed` and dates nothing more.
- `status`: `"consistent"` — every listing of the check (spam, trash, `in:anywhere`, and the interior when the check lists it) completed and every `in:anywhere` ID is in the window, spam or trash; `"inconsistent"` — all completed and at least one ID is in none of them; `"failed"` — at least one listing of the check did not complete after retries; `"skipped"` — `cross_check` was `false` or the result is truncated, so no listing of the check ran (a bounded window still lists its interior to date its messages).
- `consistent`: `true` only when `status` is `"consistent"`; `false` for the other three, so a caller checking this one field fails closed.
- `complete`: `true` only when every listing ran to its last page (`false` for `failed` and `skipped`).
- `unexplainedIds`: the IDs that make the result inconsistent; empty otherwise (always present).
- `errors`: one `{ query, page?, status, attempts }` per listing that did not complete (`page` is the 1-based page that failed); empty otherwise (always present).
- `counts`: `{ window, spam, trash, anywhere }` distinct IDs per listing; present when the cross-check ran (`consistent`, `inconsistent`, `failed`), absent when `skipped`. The same four numbers are also present as top-level `window`, `spam`, `trash` and `anywhere`.

```json
{ "status": "failed", "consistent": false, "complete": false, "unexplainedIds": [],
  "errors": [{ "query": "after:1788825599 in:anywhere", "page": 1, "status": 503, "attempts": 5 }],
  "counts": { "window": 12, "spam": 1, "trash": 0, "anywhere": 0 },
  "window": 12, "spam": 1, "trash": 0, "anywhere": 0 }
```

```json
{ "status": "skipped", "consistent": false, "complete": false, "unexplainedIds": [], "errors": [] }
```

A failed cross-check does not prevent the window from being written and does not make the result an MCP error; `status` is `incomplete` and `crossCheck` carries the detail.

### 1. Send Email (`send_email`)

Sends a new email immediately. Supports plain text, HTML, or multipart emails **with optional file attachments and inline images**.

Basic Email:
```json
{
  "to": ["recipient@example.com"],
  "subject": "Meeting Tomorrow",
  "body": "Hi,\n\nJust a reminder about our meeting tomorrow at 10 AM.\n\nBest regards",
  "cc": ["cc@example.com"],
  "bcc": ["bcc@example.com"],
  "mimeType": "text/plain"
}
```

**Email with Attachments:**
```json
{
  "to": ["recipient@example.com"],
  "subject": "Project Files",
  "body": "Hi,\n\nPlease find the project files attached.\n\nBest regards",
  "attachments": [
    "/path/to/document.pdf",
    "/path/to/spreadsheet.xlsx",
    "/path/to/presentation.pptx"
  ]
}
```

HTML Email Example:
```json
{
  "to": ["recipient@example.com"],
  "subject": "Meeting Tomorrow",
  "mimeType": "text/html",
  "body": "<html><body><h1>Meeting Reminder</h1><p>Just a reminder about our <b>meeting tomorrow</b> at 10 AM.</p><p>Best regards</p></body></html>"
}
```

Multipart Email Example (HTML + Plain Text):
```json
{
  "to": ["recipient@example.com"],
  "subject": "Meeting Tomorrow",
  "mimeType": "multipart/alternative",
  "body": "Hi,\n\nJust a reminder about our meeting tomorrow at 10 AM.\n\nBest regards",
  "htmlBody": "<html><body><h1>Meeting Reminder</h1><p>Just a reminder about our <b>meeting tomorrow</b> at 10 AM.</p><p>Best regards</p></body></html>"
}
```

**Content type.** `mimeType` can be left out on `send_email`, `draft_email`, `update_draft` and `reply_all`: the message is then `text/html` for `htmlBody` alone, `multipart/alternative` for `body` and `htmlBody`, and `text/plain` for `body` alone, with or without attachments. An explicit `text/plain` beside `htmlBody` is an error result, since the message would carry no HTML.

**Inline Images (embedded in HTML):**

Embed images inside the HTML body so they render in place, instead of arriving as separate attachments. Reference each image from `htmlBody` by its `cid`, and supply it as a file `path` or base64 `content`. Works the same way on `draft_email`, `update_draft`, and `reply_all`.

```json
{
  "to": ["recipient@example.com"],
  "subject": "Quarterly Report",
  "body": "Revenue is up. See the chart below.",
  "htmlBody": "<p>Revenue is up:</p><img src=\"cid:chart1\">",
  "inlineImages": [
    { "cid": "chart1", "path": "/path/to/chart.png" }
  ]
}
```

### 2. Draft Email (`draft_email`)
Creates a draft email without sending it. **Also supports attachments**.

```json
{
  "to": ["recipient@example.com"],
  "subject": "Draft Report",
  "body": "Here's the draft report for your review.",
  "cc": ["manager@example.com"],
  "attachments": ["/path/to/draft_report.docx"]
}
```

### 3. Read Email (`read_email`)
Retrieves the content of a specific email by its ID, with its attachments listed.

```json
{
  "messageId": "182ab45cd67ef"
}
```

**The response includes CC/BCC headers (when present), attachment details, the HTML part and, last, one section per `multipart/alternative` node (see **HTML part** and **Alternatives** in the [result contract](#batch_fetch_window-result-contract)):**
```
Subject: Project Files
From: sender@example.com
To: recipient@example.com
CC: colleague@example.com
Date: Thu, 19 Jun 2025 10:30:00 -0400

Email body content here...

Attachments (2):
- document.pdf (application/pdf, 245 KB, ID: ANGjdJ9fkTs-i3GCQo5o97f_itG...)
- spreadsheet.xlsx (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, 89 KB, ID: BWHkeL8gkUt-j4HDRp6o98g_juI...)

HTML part:
<p>Email body content here...</p>

Alternative part "0":
Plain:
Email body content here...
HTML:
<p>Email body content here...</p>
```

A message without an HTML part prints `HTML part: none` in its place, and one whose HTML part cannot be fetched `HTML part not read: <reason>`; the `Alternative part` sections follow either, and a message with no `multipart/alternative` node ends with the HTML part line.

### 4. **Download Attachment (`download_attachment`)**
Downloads email attachments to your local filesystem.

```json
{
  "messageId": "182ab45cd67ef",
  "attachmentId": "ANGjdJ9fkTs-i3GCQo5o97f_itG...",
  "savePath": "/path/to/downloads",
  "filename": "downloaded_document.pdf"
}
```

Parameters:
- `messageId`: The ID of the email containing the attachment
- `attachmentId`: The attachment ID (shown in `read_email` output for an attachment Gmail delivers by ID; an `inline` entry has none, and `gmail-get-message` returns its bytes as `inlineBase64` instead)
- `savePath`: Directory to save the file (optional, defaults to current directory)
- `filename`: Custom filename (optional, uses original filename if not provided)

Gmail issues a new attachment ID each time a message is read, so an ID from an earlier read rarely matches the message's parts. The attachment's part, which gives its name and type, is then found as `get_attachment_text` finds it: by ID, else as the one attachment of the same size, else as the message's only attachment. When two attachments of that size cannot be told apart and no `filename` is given, the download is refused with their names rather than saved under a guessed one.

### Get attachment text (`get_attachment_text`)
Returns an attachment's text, so a caller does not convert files itself.

```json
{
  "messageId": "182ab45cd67ef",
  "attachmentId": "ANGjdJ9fkTs-i3GCQo5o97f_itG...",
  "offset": 0
}
```

`offset` (optional, `--offset` in the command) is where the page returned starts in the whole text, in UTF-8 bytes; left out, the page starts at byte 0.

The result (the MCP tool's structured content, or `gmail-get-attachment-text`'s JSON) is `{ "name", "format", "text", "truncated", "sheets" }`, and also `offset`, `keptBytes`, `totalBytes` and `nextOffset` when the text is cut or an offset is given:

- Formats: PDF, DOCX, XLSX, XLSM, XLS and CSV are parsed; TXT, MD and any other `text/*` part are returned as they are, decoded as UTF-8 or, when not valid UTF-8, Windows-1252. `format` is `pdf`, `docx`, `xlsx`, `xlsm`, `xls`, `csv`, `txt`, `md` or `text`.
- A spreadsheet's `text` is one `## Sheet: <name>` heading per sheet followed by tab-separated rows of display values: formulas as their cached results, merged cells once at their top-left, leading and trailing empty rows and columns trimmed. `sheets` gives each sheet's populated span as `{ name, rows, columns }`; it is `null` for other formats.
- Only the text counts: pictures are left out of it in every format, however many and however large (a Word document of 2 KB of text and twenty 500 KB pictures returns all its text).
- One call returns at most 500 KB (512000 bytes) of UTF-8 text, ending after the last whole line that fits, or the last whole character when no line break fits. A cut text has `truncated` `true` and `offset` (where the page starts), `keptBytes`, `totalBytes` (the whole text) and `nextOffset` (where the next page starts, `null` after the last page), all in UTF-8 bytes. Passing `nextOffset` as `offset` returns the next page, and the pages joined give the text exactly. An offset past the end of the text, or inside a character, is refused (the command exits 2). A text that fits whole, asked for with no offset, is returned with no paging fields; any offset given, 0 included, gets them.
- A file that cannot be read fails with a message that names the cause in these words: `protected file` (a password is needed), `encrypted file`, `corrupt file` (damaged, or not the format its name or type claims, checked by its first bytes) or `unsupported file` (a format not listed above). The command exits 6 for these; a sign-in, network or Gmail failure exits with its own code.
- Files are parsed in a separate process with a 30-second limit, a 256 MB memory cap and an environment that carries no credential path or token; macros and formulas are never run.
- Gmail issues a new attachment id each time a message is read, so the tool finds the attachment's part by its exact id, else by the bytes' exact size, else as the message's only attachment, and fails rather than guess when attachments cannot be told apart.

### 5. Search Emails (`search_emails`)
Searches for emails using Gmail search syntax.

```json
{
  "query": "from:sender@example.com after:2024/01/01 has:attachment",
  "maxResults": 10
}
```

### 6. Modify Email (`modify_email`)
Adds or removes labels from emails (move to different folders, archive, etc.).

```json
{
  "messageId": "182ab45cd67ef",
  "addLabelIds": ["IMPORTANT"],
  "removeLabelIds": ["INBOX"]
}
```

### 7. Delete Email (`delete_email`)
Permanently deletes an email. This tool requires `gmail.full` (`https://mail.google.com/`); the default `gmail.modify` scope is not enough for Gmail's permanent-delete endpoint.

```json
{
  "messageId": "182ab45cd67ef"
}
```

### 8. List Email Labels (`list_email_labels`)
Retrieves all available Gmail labels.

```json
{}
```

### 9. Create Label (`create_label`)
Creates a new Gmail label.

```json
{
  "name": "Important Projects",
  "messageListVisibility": "show",
  "labelListVisibility": "labelShow"
}
```

### 10. Update Label (`update_label`)
Updates an existing Gmail label.

```json
{
  "id": "Label_1234567890",
  "name": "Urgent Projects",
  "messageListVisibility": "show",
  "labelListVisibility": "labelShow"
}
```

### 11. Delete Label (`delete_label`)
Deletes a Gmail label.

```json
{
  "id": "Label_1234567890"
}
```

### 12. Get or Create Label (`get_or_create_label`)
Gets an existing label by name or creates it if it doesn't exist.

```json
{
  "name": "Project XYZ",
  "messageListVisibility": "show",
  "labelListVisibility": "labelShow"
}
```

### 13. Batch Modify Emails (`batch_modify_emails`)
Modifies labels for multiple emails in batches.

```json
{
  "messageIds": ["182ab45cd67ef", "182ab45cd67eg", "182ab45cd67eh"],
  "addLabelIds": ["IMPORTANT"],
  "removeLabelIds": ["INBOX"],
  "batchSize": 50
}
```

### 14. Batch Delete Emails (`batch_delete_emails`)
Permanently deletes multiple emails in batches. This tool requires `gmail.full` (`https://mail.google.com/`); the default `gmail.modify` scope is not enough for Gmail's permanent-delete endpoint.

```json
{
  "messageIds": ["182ab45cd67ef", "182ab45cd67eg", "182ab45cd67eh"],
  "batchSize": 50
}
```

### 15. Create Filter (`create_filter`)
Creates a new Gmail filter with custom criteria and actions.

```json
{
  "criteria": {
    "from": "newsletter@company.com",
    "hasAttachment": false
  },
  "action": {
    "addLabelIds": ["Label_Newsletter"],
    "removeLabelIds": ["INBOX"]
  }
}
```

### 16. List Filters (`list_filters`)
Retrieves all Gmail filters.

```json
{}
```

### 17. Get Filter (`get_filter`)
Gets details of a specific Gmail filter.

```json
{
  "filterId": "ANe1Bmj1234567890"
}
```

### 18. Delete Filter (`delete_filter`)
Deletes a Gmail filter.

```json
{
  "filterId": "ANe1Bmj1234567890"
}
```

### 19. Create Filter from Template (`create_filter_from_template`)
Creates a filter using pre-defined templates for common scenarios.

```json
{
  "template": "fromSender",
  "parameters": {
    "senderEmail": "notifications@github.com",
    "labelIds": ["Label_GitHub"],
    "archive": true
  }
}
```

### 20. Reply All (`reply_all`)
Replies to all recipients of an email. Automatically fetches the original email to build the recipient list and sets proper threading headers (`In-Reply-To`, `References`, `threadId`).

**How it works:**
1. Fetches the original email by `messageId`
2. Builds **To** from the original sender (From header)
3. Builds **CC** from original To + CC, excluding your own email
4. Sets threading headers so the reply lands in the correct thread
5. Sends via the existing `send_email` pipeline (supports attachments, HTML, multipart)

```json
{
  "messageId": "182ab45cd67ef",
  "body": "Thanks for the update, everyone. I'll review and get back to you.",
  "mimeType": "text/plain"
}
```

**With HTML and attachments:**
```json
{
  "messageId": "182ab45cd67ef",
  "body": "Plain text fallback",
  "htmlBody": "<p>Thanks for the update. See attached notes.</p>",
  "mimeType": "multipart/alternative",
  "attachments": ["/path/to/notes.pdf"]
}
```

Parameters:
- `messageId` (required): ID of the email to reply to
- `body` (required): Reply body (plain text, or fallback when using multipart)
- `htmlBody` (optional): HTML version of the reply body
- `mimeType` (optional): `text/plain`, `text/html`, or `multipart/alternative`; left out, it follows the bodies given (see **Content type** under `send_email`)
- `attachments` (optional): Array of file paths to attach

### 21. Modify Thread (`modify_thread`)
Atomically modifies labels on an entire thread (all messages at once). Solves the problem where archiving only the latest message leaves older messages in the inbox.

```json
{
  "threadId": "182ab45cd67ef",
  "addLabelIds": ["IMPORTANT"],
  "removeLabelIds": ["INBOX"]
}
```

### 22. Report Phishing (`report_phishing`)
Reports a message as phishing using the closest public Gmail API behavior by applying the SPAM label.

```json
{
  "messageId": "182ab45cd67ef"
}
```

> **Note**: The Gmail API does not expose the full native "Report phishing" workflow. This tool applies the SPAM label as the closest available approximation.

### 23. Batch Report Phishing (`batch_report_phishing`)
Reports multiple messages as phishing in batches.

```json
{
  "messageIds": ["182ab45cd67ef", "182ab45cd67eg", "182ab45cd67eh"],
  "batchSize": 50
}
```

### 24. Send Draft (`send_draft`)
Atomically sends an existing draft via `users.drafts.send` and removes it from the Drafts folder in the same operation. Use after a `draft_email` (or `update_draft`) once the content is confirmed.

```json
{
  "draftId": "r-1234567890123456789"
}
```

### 25. Update Draft (`update_draft`)
Replaces a draft's content in place via `users.drafts.update`, **preserving the draft ID**. Critical for iteration loops (draft → user requests changes → re-draft) so Drafts doesn't accumulate N copies. Reuses the same MIME builder as `draft_email`, so attachment and threading semantics match.

```json
{
  "draftId": "r-1234567890123456789",
  "to": ["recipient@example.com"],
  "subject": "Revised Report",
  "body": "Updated draft content.",
  "cc": ["manager@example.com"],
  "attachments": ["/path/to/report.docx"]
}
```

### 26. Delete Draft (`delete_draft`)
Discards an abandoned draft via `users.drafts.delete`.

```json
{
  "draftId": "r-1234567890123456789"
}
```

#### Canonical draft lifecycle

```
draft_email(...) → draftId
  ↓ (user wants changes)
update_draft(draftId, ...)   // mutate in place, same ID
  ↓ (user confirms)
send_draft(draftId)          // atomic send + draft removal
```

Or abort: `delete_draft(draftId)`.

## Filter Management Features

### Filter Criteria

You can create filters based on various criteria:

| Criteria | Example | Description |
|----------|---------|-------------|
| `from` | `"sender@example.com"` | Emails from a specific sender |
| `to` | `"recipient@example.com"` | Emails sent to a specific recipient |
| `subject` | `"Meeting"` | Emails with specific text in subject |
| `query` | `"has:attachment"` | Gmail search query syntax |
| `negatedQuery` | `"spam"` | Text that must NOT be present |
| `hasAttachment` | `true` | Emails with attachments |
| `size` | `10485760` | Email size in bytes |
| `sizeComparison` | `"larger"` | Size comparison (`larger`, `smaller`) |

### Filter Actions

Filters can perform the following actions:

| Action | Example | Description |
|--------|---------|-------------|
| `addLabelIds` | `["IMPORTANT", "Label_Work"]` | Add labels to matching emails |
| `removeLabelIds` | `["INBOX", "UNREAD"]` | Remove labels from matching emails |
| `forward` | `"backup@example.com"` | Forward emails to another address |

### Filter Templates

The server includes pre-built templates for common filtering scenarios:

#### 1. From Sender Template (`fromSender`)
Filters emails from a specific sender and optionally archives them.

```json
{
  "template": "fromSender",
  "parameters": {
    "senderEmail": "newsletter@company.com",
    "labelIds": ["Label_Newsletter"],
    "archive": true
  }
}
```

#### 2. Subject Filter Template (`withSubject`)
Filters emails with specific subject text and optionally marks as read.

```json
{
  "template": "withSubject",
  "parameters": {
    "subjectText": "[URGENT]",
    "labelIds": ["Label_Urgent"],
    "markAsRead": false
  }
}
```

#### 3. Attachment Filter Template (`withAttachments`)
Filters all emails with attachments.

```json
{
  "template": "withAttachments",
  "parameters": {
    "labelIds": ["Label_Attachments"]
  }
}
```

#### 4. Large Email Template (`largeEmails`)
Filters emails larger than a specified size.

```json
{
  "template": "largeEmails",
  "parameters": {
    "sizeInBytes": 10485760,
    "labelIds": ["Label_Large"]
  }
}
```

#### 5. Content Filter Template (`containingText`)
Filters emails containing specific text and optionally marks as important.

```json
{
  "template": "containingText",
  "parameters": {
    "searchText": "invoice",
    "labelIds": ["Label_Finance"],
    "markImportant": true
  }
}
```

#### 6. Mailing List Template (`mailingList`)
Filters mailing list emails and optionally archives them.

```json
{
  "template": "mailingList",
  "parameters": {
    "listIdentifier": "dev-team",
    "labelIds": ["Label_DevTeam"],
    "archive": true
  }
}
```

### Common Filter Examples

Here are some practical filter examples:

**Auto-organize newsletters:**
```json
{
  "criteria": {
    "from": "newsletter@company.com"
  },
  "action": {
    "addLabelIds": ["Label_Newsletter"],
    "removeLabelIds": ["INBOX"]
  }
}
```

**Handle promotional emails:**
```json
{
  "criteria": {
    "query": "unsubscribe OR promotional"
  },
  "action": {
    "addLabelIds": ["Label_Promotions"],
    "removeLabelIds": ["INBOX", "UNREAD"]
  }
}
```

**Priority emails from boss:**
```json
{
  "criteria": {
    "from": "boss@company.com"
  },
  "action": {
    "addLabelIds": ["IMPORTANT", "Label_Boss"]
  }
}
```

**Large attachments:**
```json
{
  "criteria": {
    "size": 10485760,
    "sizeComparison": "larger",
    "hasAttachment": true
  },
  "action": {
    "addLabelIds": ["Label_LargeFiles"]
  }
}
```

## Advanced Search Syntax

The `search_emails` tool supports Gmail's search operators:

| Operator | Example | Description |
|----------|---------|-------------|
| `from:` | `from:john@example.com` | Emails from a specific sender |
| `to:` | `to:mary@example.com` | Emails sent to a specific recipient |
| `subject:` | `subject:"meeting notes"` | Emails with specific text in the subject |
| `has:attachment` | `has:attachment` | Emails with attachments |
| `after:` | `after:2024/01/01` | Emails received after a date |
| `before:` | `before:2024/02/01` | Emails received before a date |
| `is:` | `is:unread` | Emails with a specific state |
| `label:` | `label:work` | Emails with a specific label |

You can combine multiple operators: `from:john@example.com after:2024/01/01 has:attachment`

## More on the features

### Email Attachments

The server handles attachments as follows:

- **Sending Attachments**: Include file paths in the `attachments` array when sending or drafting emails
- **Attachment Detection**: MIME types and file sizes are detected from the files
- **Download**: Download an attachment Gmail delivers by ID to your local filesystem with `download_attachment`; a named part Gmail delivers inline has no attachment ID, and `gmail-get-message` returns its bytes as `inlineBase64`
- **Display**: `read_email` lists each attachment's filename, type and size, then its download ID for an attachment Gmail delivers by ID, or `inline` for a named part Gmail delivers inline
- **File types**: Any file type can be attached (documents, images, archives and so on)
- **MIME formatting**: Messages with attachments are built with Nodemailer

### Email Content Extraction

The server extracts email content from MIME structures:

- Uses the plain text part when it holds the message
- Uses the HTML part when there is no plain part: `read_email` and `gmail-get-message` return that HTML as it is, while `batch_fetch_window` converts it to text
- Uses the HTML part converted to text when the plain part is only a stub ("view this email in your browser"), in every tool that reports `bodySource`, which names the part the body came from
- Delivers the HTML part as it is beside the body, as `htmlBody`, in `read_email`, `batch_fetch_window`, `get_thread`, `get_inbox_with_threads`, `download_email`'s json file and their commands
- Handles multi-part MIME messages with nested parts
- Lists attachments (filename, type, size, and the download ID of one Gmail delivers by ID)
- Keeps the email headers (From, To, Subject, Date)

### International Character Support

The server supports non-ASCII characters in email subjects and content, including:
- Turkish, Chinese, Japanese, Korean, and other non-Latin alphabets
- Special characters and symbols
- Headers and bodies are encoded so email clients display them correctly

### Label Management

The server provides these tools for managing Gmail labels:

- **Create Labels**: Create new labels with customizable visibility settings
- **Update Labels**: Rename labels or change their visibility settings
- **Delete Labels**: Remove user-created labels (system labels are protected)
- **Find or Create**: Get a label by name or automatically create it if not found
- **List All Labels**: View all system and user labels with detailed information
- **Label Visibility Options**: Control how labels appear in message and label lists

Label visibility settings include:
- `messageListVisibility`: Controls whether the label appears in the message list (`show` or `hide`)
- `labelListVisibility`: Controls how the label appears in the label list (`labelShow`, `labelShowIfUnread`, or `labelHide`)

### Batch Operations

The server processes emails in batches:

- Up to 50 emails at once (configurable batch size)
- Large sets are split into chunks to stay within API limits
- Success or failure is reported for each message
- A failed batch is retried one message at a time

## Security Notes

- OAuth credentials are stored securely in your local environment (`~/.gmail-mcp/`)
- The server uses offline access to maintain persistent authentication
- Never share or commit your credentials to version control
- Regularly review and revoke unused access in your Google Account settings
- Credentials are stored globally but are only accessible by the current user
- **Attachment files are processed locally and never stored permanently by the server**

## Troubleshooting

1. **OAuth Keys Not Found**
   - Make sure `gcp-oauth.keys.json` is in either your current directory or `~/.gmail-mcp/`
   - Check file permissions

2. **Invalid Credentials Format**
   - Ensure your OAuth keys file contains either `web` or `installed` credentials
   - For web applications, verify the redirect URI is correctly configured

3. **Port Already in Use**
   - By default authentication uses port 3000; either free it up before running authentication, or run on a different port by passing a custom callback URL (e.g. `node dist/index.js auth http://localhost:8080/oauth2callback`)
   - If freeing port 3000, you can find and stop the process using that port
   - A custom callback URL must match one of the authorized redirect URIs registered in the Google Cloud Console

4. **Batch Operation Failures**
   - If batch operations fail, they automatically retry individual items
   - Check the detailed error messages for specific failures
   - Consider reducing the batch size if you encounter rate limiting

5. **Attachment Issues**
   - **File Not Found**: Ensure attachment file paths are correct and accessible
   - **Permission Errors**: Check that the server has read access to attachment files
   - **Size Limits**: Gmail has a 25MB attachment size limit per email
   - **Download Failures**: Verify you have write permissions to the download directory

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

### Branch workflow

This repo has a single branch, **`main`**. Changes land on `main` directly; open pull requests against `main`. Each pull request gets a security audit, a review and CI before it is merged.

CI runs a clean install, lockfile lint, dependency audit, typecheck, build and the test suite on every push and pull request.

## Credits

Authors: gongrzhe and Arty McLabin. Contributors: @MaxGhenis, @nicholas-anthony-ai, @tansanDOTeth, @JF10R, @panghy, @ShivamB25, @thisisambros, @bryankthompson, @icanhasjonas, @BrentBaccala, @soapergem and @caioribeiroclw-pixel.

## License

MIT

## Support

If you encounter any issues or have questions, please [file an issue](https://github.com/dansunotori/Gmail-MCP-Server/issues).
