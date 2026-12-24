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


_CPI_GROOVY_UDF_RULES = """## SAP Integration Suite Message Mapping Groovy UDF rules
- Target **Groovy for UDF** (SAP Integration Suite Message Mapping User-Defined Function), not an iFlow `processData(Message)` script.
- Import `com.sap.it.api.mapping.*` (plus any needed JDK classes such as `java.math.BigDecimal`). Do NOT define `processData(Message message)` and do NOT import `com.sap.gateway.ip.core.customdev.util.Message`.
- Keep the requested UDF function name, parameter types, and parameter order (including where `Output` and `MappingContext` appear).
- For **scalar UDFs** (no `Output` parameter): return the single computed value directly.
- For **single-`Output` queue UDFs**: write values to the `Output` parameter using `addValue(...)`, `addSuppress()`, `addContextChange()`, `addXSINIL()`, and check suppressed inputs with `isSuppress(value)`. Do not return a list instead of calling `output.addValue(...)`.
- For **multi-`Output` queue UDFs**: write each queue to its corresponding `Output` parameter.
- Use `MappingContext` (`getHeader(name)`, `setHeader(name, value)`, `getProperty(name)`, `setProperty(name, value)`) when reading or updating headers and exchange properties. Handle missing values explicitly; do not treat `false` or `0` as missing.
- The runner represents `Output` queue markers as `"SUPPRESS"`, `"CONTEXT_CHANGE"`, and `"XSI_NIL"`. Always use `output.addSuppress()`, `output.addContextChange()`, `output.addXSINIL()`, and `output.isSuppress(...)` rather than hard-coding marker strings.
- Prefer self-contained code and infer reusable logic from the sample arguments rather than hard-coding sample values."""


def _cpi_prompt(params: dict, expected=False, reverse=False) -> str:
    xslt = params.get("transformation_type") == "xslt"
    udf = params.get("udf") if not xslt and isinstance(params.get("udf"), dict) else None
    is_udf = bool(udf and str(udf.get("function") or "").strip())
    language, fence = ("XSLT", "xml") if xslt else ("Groovy for UDF", "groovy") if is_udf else ("Groovy", "groovy")
    if xslt:
        role_header = "You are an SAP Integration Suite XSLT expert."
        rules = (
            "Use a self-contained XSLT 1.0, 2.0, or 3.0 stylesheet (Saxon-HE) with XML input and output. "
            "Bind named String parameters as xs:string and XML parameters as document nodes. "
            "Do not use external documents, imports, or extension functions."
        )
        separator = " "
    elif is_udf:
        role_header = "You are an SAP Integration Suite Message Mapping Groovy UDF expert (Groovy for UDF)."
        rules = _CPI_GROOVY_UDF_RULES
        separator = "\n\n"
    elif reverse:
        role_header = "You are an SAP Integration Suite Groovy expert (Groovy for SAP Integration Suite iFlow scripts)."
        rules = (
            "Use an SAP CPI Groovy script with a processData(Message message) entry point. "
            "Import com.sap.gateway.ip.core.customdev.util.Message, read the body with getBody(String), "
            "and read metadata with getHeader(name, Type) and getProperty(name). "
            "Set the transformed body and return the Message. When expected output headers or exchange properties "
            "are supplied, set them with message.setHeader(name, value) and message.setProperty(name, value). "
            "Do not rely on external services or files."
        )
        separator = " "
    else:
        role_header = "You are an SAP Integration Suite Groovy expert (Groovy for SAP Integration Suite iFlow scripts)."
        rules = _CPI_GROOVY_GENERATION_RULES
        separator = "\n\n"

    labels = {"payload": "Payload", "headers": "Headers", "exchangeProperties": "Exchange Properties",
              "xsltParam": "XSLT parameter"}
    sections = [f"{role_header}{separator}{rules}"]
    payload_format = "XML" if xslt else "JSON"

    if is_udf:
        output_names = udf.get("output_names") if isinstance(udf.get("output_names"), list) else []
        udf_lines = [
            f"Function name: `{udf['function']}`",
            f"Sample data arguments (JSON array, excluding `Output`/`MappingContext`): `{json.dumps(udf.get('args', []), ensure_ascii=False)}`",
        ]
        if output_names:
            udf_lines.append(
                f"Output queue parameters (multi-Output, JSON object keys): `{json.dumps(output_names, ensure_ascii=False)}`"
            )
        sections.append("## UDF target\n" + "\n".join(f"- {line}" for line in udf_lines))
        raw_inputs = params.get("inputs") or []
        if raw_inputs:
            sections.append("## Context inputs")
            for item in raw_inputs:
                role = item.get("role") or "payload"
                if role == "payload":
                    continue
                fmt = item.get("format", "JSON")
                display_format = "Java object (JSON representation)" if fmt == "JAVA" else fmt
                sections.append(f"{labels.get(role, 'Input')} ({item.get('id', role)}, {display_format}):\n```\n{item.get('content', '')}\n```")
                if role in ("headers", "exchangeProperties") and item.get("formats"):
                    sections.append(f"Per-entry {labels[role]} formats: {json.dumps(item['formats'], ensure_ascii=False)}")
    else:
        inputs = params.get("inputs") or [{
            "id": "payload", "role": "payload", "format": params.get("input_format") or ("XML" if xslt else "JSON"),
            "content": params.get("input_payload", ""),
        }]
        sections.append("## Inputs")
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
        if is_udf and expected:
            sections.append(
                "For Groovy for UDF expected output: a single-`Output` queue UDF produces a JSON array of queue values; "
                "a multi-`Output` queue UDF produces a JSON object keyed by the `Output` parameter names; "
                "a scalar UDF (no `Output` parameter) returns the output value directly."
            )
    if output_format == "JAVA" and not xslt and not is_udf:
        sections.append(
            "Java output is displayed as JSON. When returning a Java payload, set the message body to the "
            "required Map, List, or nested combination, not a JSON String."
        )
    if expected:
        if is_udf:
            sections.append(
                "## Infer a reusable UDF\n"
                "The supplied arguments and metadata are sample runtime values. Infer the transformation rule "
                "from them and the expected output; do not hard-code sample input values into the UDF. "
                "Read values from the function parameters and `MappingContext` at runtime."
            )
        else:
            sections.append(
                "## Infer a reusable transformation\n"
                "The supplied payloads and metadata are sample runtime values. Infer the transformation rule "
                "from the inputs and expected output; do not hard-code sample input values into the script. "
                "Read the current message payload, headers, exchange properties, or XSLT parameters at runtime. "
                "Use constants only for values that are genuinely constant in the expected result."
            )
    if expected and not xslt:
        if params.get("expected_headers") or params.get("expected_exchange_properties"):
            if is_udf:
                sections.append(
                    "For expected output headers and exchange properties, update them via `context.setHeader(name, value)` "
                    "and `context.setProperty(name, value)`, deriving values dynamically from the UDF arguments or "
                    "`context.getHeader(...)` / `context.getProperty(...)` rather than hard-coding sample values."
                )
            else:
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
        if is_udf:
            sections.append(
                "Return only the JSON array of sample UDF arguments in a fenced `json` code block. "
                "Keep the supplied headers and exchange properties unchanged."
            )
        else:
            fence = {"JSON": "json", "JAVA": "json", "XML": "xml", "TXT": "text"}.get(payload_format, "text")
            reverse_format = "JSON representation of the Java payload" if payload_format == "JAVA" else f"{payload_format} payload"
            sections.append(f"Return only the {reverse_format} in a fenced `{fence}` code block. "
                            "Keep the supplied metadata and parameters unchanged.")
    elif is_udf:
        sections.append(f"Write a Groovy for UDF function matching the requested signature and producing {output_format} output. "
                        f"Return only the complete script in a fenced `{fence}` code block. "
                        "Do not run the script yourself; the playground runs it in isolation.")
    else:
        target_label = "XSLT" if xslt else "Groovy for SAP Integration Suite"
        sections.append(f"Write a {target_label} transformation that produces {output_format} output. "
                        f"Return only the complete script in a fenced `{fence}` code block. "
                        "Do not run the script yourself; the playground runs it in isolation.")
    return "\n\n".join(sections)


def cpi_generate_transform_from_input(params: dict) -> str:
    return _cpi_prompt(params)


def cpi_generate_transform_from_expected(params: dict) -> str:
    return _cpi_prompt(params, expected=True)


def cpi_generate_input_from_transform(params: dict) -> str:
    return _cpi_prompt(params, reverse=True)
