"""
Feature prompt templates for Agent Harness Template

Each function returns a self-contained prompt that instructs the Agent 
to produce a well-structured markdown result.
"""
import json

def playground(prompt: str) -> str:
    """Return the base prompt for the generic Agent Playground."""
    return f"""You are a generalized AI assistant.

The user wants to execute a task: "{prompt}"

## Your Task

Analyze the user's request and act on it using your available tools.

You have access to a secure, isolated shell environment.
Use your shell tool to execute commands, interact with APIs, read local files,
and perform any operations necessary to complete the task.

## Rules

- Show your work: if you run a command, explain briefly what you are doing.
- Handle errors gracefully: if a command fails, read the error and try a different approach.
- Produce clear, structured markdown output.

**GitHub interactions — MANDATORY rule:**
ALWAYS use the `gh` CLI (GitHub CLI) for ALL GitHub operations.
NEVER call the GitHub REST API directly (no `curl https://api.github.com/...`, no `web_fetch` against github.com/api, no MCP `github_*` HTTP tools).
If `gh` is not authenticated or returns an error, report that error — do NOT fall back to the API.

Examples:
- List repos: `gh repo list <org> --limit 10 --json name,updatedAt,url`
- View issues: `gh issue list --repo <org/repo>`
- PRs: `gh pr list --repo <org/repo>`
- Clone / create: `gh repo clone ...` / `gh repo create ...`

"""



_CPI_GROOVY_GENERATION_RULES = """## SAP Integration Suite Groovy rules
- Import `com.sap.gateway.ip.core.customdev.util.Message`, define `def Message processData(Message message)`, and return the same message. For text payloads, use `message.getBody(String)`. Call `message.setBody(...)` only when the task requires a body change.
- Read individual headers with `message.getHeader(name, Type)` and exchange properties with `message.getProperty(name)`. Use `message.getHeaders()` and `message.getProperties()` only for bulk access. Update individual entries with `message.setHeader(name, value)` and `message.setProperty(name, value)` without replacing unrelated metadata. Handle missing values explicitly; do not treat `false` or `0` as missing.
- Use `groovy.json.JsonSlurper` to parse JSON and `groovy.json.JsonOutput` to serialize it. For XML, use `XmlSlurper` and `groovy.xml.MarkupBuilder` as appropriate. Use `groovy.xml.XmlSlurper` by default (supported by the playground's Groovy 3 runner) or `groovy.util.XmlSlurper` for older tenant runtimes that require it. Handle XML namespaces and empty input as appropriate. Don't parse or reserialize an unchanged payload.
- When working with message attachments, pair `message.getAttachments()` with `message.setAttachments(map)` for data handlers, or `message.getAttachmentWrapperObjects()` with `message.setAttachmentWrapperObjects(map)` for SAP attachment wrappers. Preserve unrelated attachments. The runner supports in-memory attachments created by the script. The playground does not supply or return message attachments.
- Generate tenant-specific Groovy when requested. Use the real SAP APIs and imports, not playground-only helpers. For Secure Store, use `ITApiFactory.getService(SecureStoreService.class, null)` with `com.sap.it.api.ITApiFactory` and `com.sap.it.api.securestore.SecureStoreService`. Read the configured alias (for example, from an exchange property); never hard-code or expose credentials or tokens in output or logs. For message logging, use `messageLogFactory.getMessageLog(message)` and check for null.
- Prefer self-contained code for ordinary transformations. Keep requested tenant dependencies rather than replacing them with mock logic. The playground is not a tenant: Secure Store returns fixed, non-empty mock credentials and tokens, logging is mocked, and other tenant services or external resources may be unavailable."""


def _cpi_prompt(params: dict, expected=False, reverse=False) -> str:
    xslt = params.get("transformation_type") == "xslt"
    language, fence = ("XSLT", "xml") if xslt else ("Groovy", "groovy")
    rules = (
        "Use a self-contained XSLT 1.0, 2.0, or 3.0 stylesheet (Saxon-HE) with XML input and output. "
        "Bind named String parameters as xs:string and XML parameters as document nodes. "
        "Do not use external documents, imports, or extension functions."
    ) if xslt else (
        "Use an SAP CPI Groovy script with a processData(Message message) entry point. "
        "Import com.sap.gateway.ip.core.customdev.util.Message, read the body with getBody(String), "
        "and read metadata with getHeader(name, Type) and getProperty(name). "
        "Set the transformed body and return the Message. When expected output headers or exchange properties "
        "are supplied, set them with message.setHeader(name, value) and message.setProperty(name, value). "
        "Do not rely on external services or files."
    ) if reverse else _CPI_GROOVY_GENERATION_RULES
    inputs = params.get("inputs") or [{
        "id": "payload", "role": "payload", "format": params.get("input_format") or ("XML" if xslt else "JSON"),
        "content": params.get("input_payload", ""),
    }]
    labels = {"payload": "Payload", "headers": "Headers", "exchangeProperties": "Exchange Properties",
              "xsltParam": "XSLT parameter"}
    separator = " " if xslt or reverse else "\n\n"
    sections = [f"You are an SAP Integration Suite {language} expert.{separator}{rules}", "## Inputs"]
    payload_format = "XML" if xslt else "JSON"
    for item in inputs:
        role = item.get("role") or "payload"
        fmt = item.get("format", payload_format)
        if role == "payload":
            payload_format = fmt
        if role != "payload" or not reverse:
            display_format = ("String" if role == "xsltParam" and fmt == "TXT" else
                              "Java object (JSON representation)" if fmt == "JAVA" else fmt)
            sections.append(f"{labels.get(role, 'Input')} ({item.get('id', 'payload')}, {display_format}):\n```\n{item.get('content', '')}\n```")
            if role in ("headers", "exchangeProperties") and item.get("formats"):
                sections.append(f"Per-entry {labels[role]} formats: {json.dumps(item['formats'], ensure_ascii=False)}")

    if not xslt:
        sections.append(
            "JSON-format payloads, headers, and exchange properties are Strings. Use JsonSlurper.parseText "
            "when the script needs to read their JSON structure. JAVA-format values are shown as JSON, "
            "but the playground passes them as native Java values (Maps, Lists, and nested combinations). "
            "Read a Java payload with message.getBody(); do not parse its editor representation in Groovy."
        )

    script = params.get("transform_script")
    if script:
        sections.append(f"## Current script\n```{fence}\n{script}\n```")
    output_format = "XML" if xslt else params.get("output_format", "JSON")
    if expected or reverse:
        sections.append(f"## Expected {output_format} output\n```\n{params.get('expected_output', '')}\n```")
    if output_format == "JAVA" and not xslt:
        sections.append(
            "Java output is displayed as JSON. When returning a Java payload, set the message body to the "
            "required Map, List, or nested combination, not a JSON String."
        )
    if expected:
        sections.append(
            "## Infer a reusable transformation\n"
            "The supplied payloads and metadata are sample runtime values. Infer the transformation rule "
            "from the inputs and expected output; do not hard-code sample input values into the script. "
            "Read the current message payload, headers, exchange properties, or XSLT parameters at runtime. "
            "Use constants only for values that are genuinely constant in the expected result."
        )
    if expected and not xslt:
        if params.get("expected_headers") or params.get("expected_exchange_properties"):
            sections.append(
                "For expected output headers and exchange properties, compare each expected sample value "
                "with the input metadata and preserve any data dependency dynamically. For example, if the "
                "input exchange property OrderID is `sample-OrderID` and the expected OrderStatus is "
                "`Processed_sample-OrderID`, set OrderStatus from `\"Processed_\" + "
                "message.getProperty('OrderID')`; do not set it to the literal `Processed_sample-OrderID`."
            )
        for key, label in (
            ("expected_headers", "Expected output headers"),
            ("expected_exchange_properties", "Expected output exchange properties"),
        ):
            values = params.get(key)
            if isinstance(values, dict) and values:
                sections.append(f"## {label} (JSON object)\n```json\n"
                                f"{json.dumps(values, ensure_ascii=False, indent=2)}\n```")
    sections.append(f"## User instructions\n{params.get('prompt', '')}")
    if reverse:
        fence = {"JSON": "json", "JAVA": "json", "XML": "xml", "TXT": "text"}.get(payload_format, "text")
        reverse_format = "JSON representation of the Java payload" if payload_format == "JAVA" else f"{payload_format} payload"
        sections.append(f"Return only the {reverse_format} in a fenced `{fence}` code block. "
                        "Keep the supplied metadata and parameters unchanged.")
    else:
        sections.append(f"Write a {language} transformation that produces {output_format} output. "
                        f"Return only the complete script in a fenced `{fence}` code block. "
                        "Do not run the script yourself; the playground runs it in isolation.")
    return "\n\n".join(sections)


def cpi_generate_transform_from_input(params: dict) -> str:
    return _cpi_prompt(params)


def cpi_generate_transform_from_expected(params: dict) -> str:
    return _cpi_prompt(params, expected=True)


def cpi_generate_input_from_transform(params: dict) -> str:
    return _cpi_prompt(params, reverse=True)
