"""
Feature prompt templates for Agent Harness Template

Each function returns a self-contained prompt that instructs the Agent 
to produce a well-structured markdown result.
"""

_MERMAID_INSTRUCTION = """

## MANDATORY: Diagram(s)

You MUST include one or more diagrams at the END of your response.

**Diagram format rules (follow strictly):**
- DEFAULT: use Mermaid (`mermaid` fenced code block). Follow every rule in the
  /mermaid-expert skill for chart-type selection, valid syntax, and styling.
- ONLY use the /drawio skill (`.drawio` XML) if the user explicitly asked for
  a draw.io diagram — otherwise always produce Mermaid.

Replace placeholder values with actual data. Generate as many diagrams as needed.
"""

def playground(prompt: str, generate_diagram: bool = False) -> str:
    """Return the base prompt for the generic Agent Playground."""
    diagram_section = _MERMAID_INSTRUCTION if generate_diagram else ""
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

{diagram_section}
"""


def dw_generate_transform_from_input(params: dict, generate_diagram: bool = False) -> str:
    """Prompt: Given input payload + user instructions → generate DataWeave script."""
    prompt = params.get('prompt', '')
    input_payload = params.get('input_payload', '')
    input_format = params.get('input_format', 'JSON')
    return f"""You are a DataWeave 2.0 expert.

Given this {input_format} input payload:
{input_payload}

User Instructions: {prompt}

Write a DataWeave 2.0 script to transform it. Output ONLY the DataWeave script inside a ```dataweave markdown code block."""


def dw_generate_transform_from_expected(params: dict, generate_diagram: bool = False) -> str:
    """Prompt: Given input payload + expected output → generate DataWeave script."""
    prompt = params.get('prompt', '')
    input_payload = params.get('input_payload', '')
    expected_output = params.get('expected_output', '')
    input_format = params.get('input_format', 'JSON')
    output_format = params.get('output_format', 'JSON')
    return f"""You are a DataWeave 2.0 expert.

Given this {input_format} input payload:
{input_payload}

And this {output_format} expected output:
{expected_output}

User Instructions: {prompt}

Write a DataWeave 2.0 script to transform the input into the expected output. Output ONLY the DataWeave script inside a ```dataweave markdown code block."""


def dw_generate_input_from_transform(params: dict, generate_diagram: bool = False) -> str:
    """Prompt: Given DataWeave script + expected output → reverse-engineer input."""
    prompt = params.get('prompt', '')
    transform_script = params.get('transform_script', '')
    expected_output = params.get('expected_output', '')
    output_format = params.get('output_format', 'JSON')
    return f"""You are a DataWeave 2.0 expert.

Given this DataWeave 2.0 script:
{transform_script}

And this {output_format} expected output:
{expected_output}

User Instructions: {prompt}

Reverse-engineer and provide the required input payload that would produce this output when run through the script. Output ONLY the input payload inside a markdown code block."""
