# CPI Playground

CPI Playground is a web-based workspace for creating, testing, and AI-generating **Groovy**, **Groovy (UDF)**, and **XSLT** transformations for SAP Integration Suite (Cloud Integration / CPI). Its three-pane layout keeps inputs, transformation logic, and outputs together, with a collapsible **Console** row underneath.

## Features

### Groovy
- Runs SAP Integration Suite iFlow scripts with a `def Message processData(Message message)` entry point.
- Supports `JSON`, `JAVA`, `XML`, and `TXT` payloads (`JSON` passes raw text for `JsonSlurper.parseText`; `JAVA` shows JSON in the editor and passes native Maps/Lists at runtime).
- Manages **Headers** and **Exchange Properties** independently with per-entry format selectors and live metadata counts on both Input and Output panes.
- Auto-detects referenced headers and exchange properties as you edit (keeping manual entries and existing edits intact; removing stale detected entries).
- Supports in-memory attachments (`getAttachments` / `getAttachmentWrapperObjects`), mocked `SecureStoreService`, and `messageLogFactory` logging.
- Preserves returned payload, header, and exchange property formats and values.

### Groovy (UDF)
- Auto-detected inside **Groovy** mode (no separate top-level mode button): any script without `processData(...)` that defines function(s) accepting `Output` and/or `MappingContext` switches into UDF execution automatically.
- Supports **scalar UDFs** (return a single value), **single-`Output` queue UDFs** (returns JSON array), and **multi-`Output` queue UDFs** (returns keyed JSON object; `Output` parameters supported in **any** parameter position).
- Replaces the Input **Payload** tab with an **Arguments** tab (typed dropdown per parameter with `TXT`/`JSON`/`Java`/`XML` format selector) and shows a **UDF** badge plus a function selector dropdown for multi-function files.
- Supports `MappingContext` (`getHeader`, `setHeader`, `getProperty`, `setProperty`) with auto-detected header/property names and returns mutated headers/properties in the Output tabs.
- Adapts the Output pane primary tab label automatically: **Result** (scalar), **Queue** (single `Output`), or **Queues** (multi-`Output`).
- Includes a **Code | Queue** toggle for queue UDFs (defaulting to **Queue**, which splits the Output pane between pretty-printed JSON and a visual queue table with colored pills for `SUPPRESS`, `CONTEXT_CHANGE`, `XSI_NIL`, and `null`, and side-by-side columns for multi-`Output` queues).
- Handles bare package imports, comment-safe signature parsing, overloaded methods (array vs. scalar compatibility), trailing imports, zero-data-arg UDFs, and primitive/boxed/array coercions (`String`, `int`, `short`, `byte`, `long`, `float`, `double`, `boolean`, `BigDecimal`, `Object[]`).

### XSLT
- Executes **XSLT 1.0, 2.0, and 3.0** stylesheets through **Saxon-HE** with XML input and output.
- Supports named **XSLT Params** bound individually as `xs:string` (String) or `document-node()` (XML).
- Auto-detects top-level `<xsl:param>` declarations (preserving defaults until edited, up to the 64-parameter limit).
- Captures `<xsl:message>` output in the **Console** pane.
- Enforces single well-formed XML output and disables DTDs, external resources, extension functions, and secondary result documents.

### Workspace, Examples, Console & AI
- **Examples Menu:** Click **Examples** next to **Transform** to inject ready-to-run fictional examples grouped under **Groovy**, **Groovy (UDF)** (`Scalar`, `Single Output`, `Multi-Output`), and **XSLT**.
- **Execution Console:** Collapsible row below the workspace capturing `println`, `System.err`, SLF4J, `messageLogFactory`, and `xsl:message` logs (up to 64 KiB, with truncation notice). When hidden, a pulsing amber dot signals new logs and a red dot signals errors.
- **Keyboard Shortcut:** Press **`Ctrl+Enter`** (or **`Cmd+Enter`** on macOS) from any editor to run **Transform**.
- **AI Generation & Auto Recover:** Supports GitHub Copilot, Antigravity, Claude, and Codex to generate **Groovy for SAP Integration Suite**, **Groovy for UDF**, or **XSLT** from inputs or expected output, or reverse-engineer a payload (for Groovy iFlow scripts and XSLT). Auto Recover runs up to three attempts and displays structured **Expected vs Actual** mismatches (queue indices, multi-`Output` keys, lines, headers, and exchange properties) in both the Output diff banner and AI retry feedback.
- **Trace Imports:** Supports **CPI Helper Trace Bridge** (`#cpi-import=<UUID>`), **Legacy GroovyDebugX URL import** (`/<token>`), and **XSLTDebugX IDE `#share/` Custom URL import**.

## Example: Groovy transformation with headers and exchange properties

This example shows a Groovy transformation using the payload together with CPI headers and exchange properties. The Input and Output panes display counts for their configured metadata.

![CPI Playground Groovy transformation with headers and exchange properties](screenshots/Groovy_Transform_With_Metadata.png)

## Screenshots

See [SCREENSHOTS.md](SCREENSHOTS.md) for a full walkthrough of **Examples**, **Groovy**, **Groovy (UDF)** (Scalar, Single Output, and Multi-Output Queue views), **XSLT**, **Execution Console**, **Expected Output Diff**, and the **AI Generation Engine**.

## Quick start (without Docker)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:CPI_RUNNER_MODE = 'local'
python -m uvicorn app.main:app --host 127.0.0.1 --port 8080 --reload --no-proxy-headers
```

Run from the repository root with JDK 17 on `PATH` and open `http://127.0.0.1:8080`. The transformation API runs Java with `runner/groovy-runner.jar` from this project (built from [integration-script-runner](https://github.com/kmarrrahul/integration-script-runner); rebuild locally from `integration-script-runner` when testing newer UDF features); Docker isn't needed. On Windows, use a current Python patch release.

**Local mode is for trusted scripts only.** Groovy runs with your user's filesystem and network permissions, so review AI-generated scripts before running them. Turn off **Auto-run Transform** and **Agent Auto Recover** if you want to review first. Do not expose local mode through a reverse proxy or shared server. To enable GitHub OAuth, configure `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, and `GITHUB_OAUTH_REDIRECT_URI`.

Both execution modes disable XSLT DTDs, external resources, extension functions, and secondary result documents. The runner emulates the CPI message interface; it does not connect to a CPI tenant.

## Docker

```powershell
docker build -t cpi-transformation-runner:local .\runner
docker build -t cpi-playground:latest .
docker run --rm -p 127.0.0.1:8080:8080 --env CPI_RUNNER_URL --env CPI_RUNNER_TOKEN cpi-playground:latest
```

For shared deployments, use the isolated runner. It starts a disposable, non-root container with no host mounts, app credentials, or network access, and enforces CPU, memory, process, and wall-clock limits. The web image does not need Docker daemon access. Run the relay on a dedicated Linux-container Docker host with the runner image built as above. Install the relay dependencies with `pip install fastapi uvicorn httpx`, set `CPI_RUNNER_IMAGE` and a strong `CPI_RUNNER_TOKEN`, and run `python -m uvicorn app.routers.transformation:runner_app --host 127.0.0.1 --port 8081` from this repository. Put the relay behind a private HTTPS reverse proxy. Set `CPI_RUNNER_URL` in the web app to its complete HTTPS URL ending in `/api/cpi/transform`, and set the same `CPI_RUNNER_TOKEN`. Don't mount the Docker socket in the web app. Put public deployments behind authentication and rate limits.

Kubernetes manifests are in `k8s/`. Update their example image, host, and OAuth settings, and set the optional `cpi-runner-url` and `cpi-runner-token` keys in the `cpi-playground-credentials` secret to enable execution.

## Browser extension trace import

The Firefox, Chrome, or Edge extension should start a transfer only after the
user clicks **Open in CPI Playground**:

1. Generate a fresh UUID (`crypto.randomUUID()`), keep the trace in extension
   memory, and open the configured Playground URL with `#cpi-import=<UUID>`.
   Record the tab ID returned by `tabs.create`. Only the UUID belongs in the URL.
2. Use a top-frame Playground content script. Listen for `ready` before posting
   a `ready-request` with `{ channel: "cpi-playground", type: "ready-request",
   version: 1, transferId }` to `location.origin`. The Playground echoes the
   transfer ID in `ready` once the editors are initialized.
3. Before releasing the trace, verify that the content script's extension
   message came from the recorded tab, frame `0`, and the configured Playground
   origin and path, with the expected transfer ID. Send the trace only with
   `tabs.sendMessage(tabId, message, { frameId: 0 })`. The content script should
   recheck its URL and fragment before relaying via
   `window.postMessage(message, location.origin)`. Never broadcast the trace or
   target the currently active tab as a fallback.
4. The import message uses `{ channel: "cpi-playground", type: "import-context",
   version: 1, transferId, context }`. `context` has `transformationType`
   (`groovy` or `xslt`), `script`, and `payload: { format, content }`. Groovy
   accepts `headers` and `exchangeProperties`; XSLT accepts `xsltParams` and
   requires an XML payload. Metadata lists contain `{ name, format, content }`
   entries; XSLT parameter formats are `TXT` and `XML`. Groovy input/output
   format selectors include `Java`, represented by JSON in the editor. For
   Groovy, metadata `content` may be a JSON-native value, including nested objects and arrays;
   native Java Map/List values can also be sent as `value`. The Playground
   displays these as JSON. Use `JAVA` to give the script native Maps/Lists,
   or `JSON` to give it JSON text. On trace import, CPI Helper attempts to
   recover nested Maps and Lists from Java `toString()` output, such as
   `{Engineering=[Alice, Charlie]}`. It sends recovered collections as JSON
   with the `JAVA` label, not as raw `toString()` text. Valid JSON keeps its
   `JSON` label. Recovery is best effort: the trace text does not preserve
   exact Java types or distinguish delimiters inside unquoted values.
5. The Playground replies with `import-result` and the same `transferId`, plus
   `ok` and an error on failure. On success it removes the fragment and stops
   listening. Discard pending trace data on completion, tab closure, or a
   short timeout. Import does not run a transformation or submit to AI.

The fragment scopes the receiver; it does not authenticate scripts already
running in the Playground page. For local testing without an extension, run
`window.cpiPlaygroundTestImport()` in the localhost browser console.

### Legacy URL import (original GroovyDebugX)

In the original extension, choose **Custom URL** under **External Groovy IDE**.
Set it to the Playground base URL with a trailing slash (for example
`http://localhost:8080/` or `https://cpi-playground.example.com/agents/cpi-playground/`).
GroovyDebugX appends a Base64URL token as a path segment. No query string,
fragment, or extension update is needed. This is not the Contiva protocol.

Playground clears the token from the address bar and decodes it in the browser.
It imports the script, body, headers, and exchange properties into the editor
without running the script or invoking AI. JSON stays text, XML and TXT stay
strings, and recoverable Java Maps/Lists are passed to Groovy as native values.
The runner still requires `processData`; legacy imports with a different
entry point show a warning.

The path contains the trace data, so it may appear in browser history and
server or proxy access logs. Do not share legacy links containing sensitive
data. Prefer the updated extension's Trace Bridge for sensitive or large traces:
URL limits may apply, and the original extension cannot recover data it
omitted or truncated. Legacy import requires browser support for raw DEFLATE.

### XSLTDebugX IDE Custom URL import

In CPI Helper's **XSLTDebugX IDE** plugin settings, choose **Custom URL** under
**External XSLT IDE** and set it to the Playground base URL with a trailing slash
(for example `http://localhost:8080/` or
`https://cpi-playground.example.com/agents/cpi-playground/`, or with `/share/`
appended). XSLTDebugX opens the URL with `#share/<encoded>` containing raw-DEFLATE
compressed `{ xml, xslt, headers, properties }` data.

Playground removes the `#share/...` fragment (and any `/share/` suffix) from the
address bar and decodes it in the browser. It switches to **XSLT** mode, loads
the XML payload and stylesheet into the editors without running execution or AI,
and maps captured headers and exchange properties into **XSLT Params** (matching
declared `<xsl:param>` names and `document-node()`/`node()` XML values first, up
to the 64-parameter API limit). Like legacy Groovy URLs, `#share/` import
requires browser support for raw DEFLATE.

## Transformation API

`POST /api/cpi/transform` accepts `transformation_type` (`groovy` or `xslt`), `transform_script`, and `inputs`. Each input has `id`, `role`, `format`, and `content`:

```json
{
  "transformation_type": "xslt",
  "transform_script": "<xsl:stylesheet version=\"3.0\" xmlns:xsl=\"http://www.w3.org/1999/XSL/Transform\"><xsl:param name=\"region\"/><xsl:template match=\"/\"><out><xsl:value-of select=\"$region\"/></out></xsl:template></xsl:stylesheet>",
  "inputs": [
    {"id": "payload", "role": "payload", "format": "XML", "content": "<in/>"},
    {"id": "region", "role": "xsltParam", "format": "TXT", "content": "EMEA"}
  ]
}
```

For Groovy, optional input roles are `exchangeProperties` and `headers`. Pass their values as a JSON object encoded in `content`, and supply a `formats` map to set each entry's format. For example, with `"formats": {"NativeOrder": "JAVA", "JsonOrder": "JSON"}`, the decoded `content` object is `{"NativeOrder":{"id":1},"JsonOrder":"{\"id\":1}"}`. Groovy receives `NativeOrder` as a Map and `JsonOrder` as a String. `XML` and `TXT` entries also take strings. Comma-delimited content is treated as `TXT`. For compatibility, entries with no per-name label are passed through as decoded JSON values. For payloads, `JAVA` parses the JSON content to a native value; other formats supply text. A single body can also be supplied as `input_payload` and `input_format` instead of `inputs`.

To execute a Groovy Message Mapping UDF instead of `processData`, pass an optional `udf` object in Groovy mode (rejected in XSLT mode; `payload` input may be omitted):

```json
{
  "transformation_type": "groovy",
  "transform_script": "import com.sap.it.api.mapping.*\npublic void split(String[] items, Output aOut, Output bOut, String sep) { ... }",
  "inputs": [],
  "udf": {
    "function": "split",
    "args": [["NORTH#104", "SOUTH#209"], "#"],
    "output_names": ["aOut", "bOut"]
  }
}
```

- Scalar UDFs (no `Output` parameter) return their value in `output` (and `outputFormat: "JAVA"` for non-string values).
- Single-`Output` UDFs return a JSON array in `output` with `outputFormat: "JSON"`.
- Multi-`Output` UDFs return a JSON object keyed by `output_names` (or `output1`, `output2`, ... if omitted) with `outputFormat: "JSON"`.
- Mutated `MappingContext` headers and exchange properties are returned in `headers` and `exchangeProperties`.

Successful responses include `outputFormat` (`JSON`, `JAVA`, `XML`, or `TXT`). Groovy also returns `headerFormats` and `exchangePropertyFormats` maps keyed by the names in `headers` and `exchangeProperties`. The existing value fields are unchanged. An unchanged value retains its input label when supplied; new or changed values are classified from the result. Unlabeled strings are recognized as XML or JSON; other text, including comma-delimited content, is `TXT`. XSLT always returns `outputFormat: "XML"` and has no metadata maps. Errors use `{"error":"..."}`. Requests are limited to 1 MiB and execution to 10 seconds per runner.

## AI provider API

The existing AI provider routes remain available:

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/health` | Health check |
| `GET` | `/api/version` | Copilot SDK and CLI versions |
| `POST` | `/api/models` | List models for a provider |
| `POST` | `/api/run` | Start an AI session |
| `POST` | `/api/followup` | Continue an AI session |

Bruno requests for the existing API are available in `bruno-collection/`.
