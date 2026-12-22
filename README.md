# CPI Playground

CPI Playground is a web-based workspace for creating and running Groovy and XSLT transformations for SAP Integration Suite. Its three-pane layout keeps input data, transformation logic, and output together in both modes.

- **Groovy:** Supply a JSON, Java, XML, or text body. In the Exchange Properties and Headers tabs, pick a name from the dropdown and edit its value independently. `JSON` passes text that your script can read with `JsonSlurper.parseText`. `JAVA` uses JSON in the editor only; your script receives native values such as Maps and Lists. Use a CPI `processData(Message message)` function that returns the transformed message.
- **XSLT:** Supply an XML payload and an XSLT 1.0, 2.0, or 3.0 stylesheet. Add parameters individually: String is bound as `xs:string`, and XML is bound as a `document-node()`. The output must be a single well-formed XML document.
- **AI:** Generate a transformation from inputs or an expected output, or reverse-engineer the payload. Auto-run uses the same API as Transform. Agent Auto Recover compares executed output against the expected result and tries up to three candidates.

As you edit a script, the Input pane seeds detected Groovy headers, exchange properties, and top-level XSLT parameters with editable values. The counts include both script-detected and manually added inputs. Detected inputs are removed when they no longer appear in the script, while manually added inputs and their values are preserved. Your payload and edits to entries still in use are also preserved. When a stylesheet declares a default, it keeps using that default until you edit the detected value.

## Example: Groovy transformation with headers and exchange properties

This example shows a Groovy transformation using the payload together with CPI headers and exchange properties. The Input and Output panes display counts for their configured metadata.

![CPI Playground Groovy transformation with headers and exchange properties](screenshots/Groovy_Transform_With_Metadata.png)

## Quick start (without Docker)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:CPI_RUNNER_MODE = 'local'
python -m uvicorn app.main:app --host 127.0.0.1 --port 8080 --reload --no-proxy-headers
```

Run from the repository root with JDK 17 on `PATH` and open `http://127.0.0.1:8080`. The transformation API runs Java with `runner/groovy-runner.jar` from this project (from [integration-script-runner `v1.0.0`](https://github.com/kmarrrahul/integration-script-runner/releases/tag/v1.0.0), SHA-256 `4c68140b16b53a40b275062699d8de1744493d4a02bbd480f32a35319ae4d5c8`); Docker isn't needed. On Windows, use a current Python patch release.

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
