"""
Feature prompt templates for Agent Harness Template

Each function returns a self-contained prompt that instructs the Agent 
to produce a well-structured markdown result.
"""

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



def dw_generate_transform_from_input(params: dict) -> str:
    """Prompt: Given input payload + user instructions → generate DataWeave script."""
    prompt = params.get('prompt', '')
    input_payload = params.get('input_payload', '')
    input_format = params.get('input_format', 'JSON')
    return f"""You are a DataWeave 2.0 expert.

Given this {input_format} input payload:
{input_payload}

User Instructions: {prompt}

Write a DataWeave 2.0 script to transform it. Output ONLY the DataWeave script inside a ```dataweave markdown code block."""


def _build_inputs_section(params: dict) -> tuple[str, str]:
    inputs = params.get('inputs')
    if inputs:
        inputs_text = ""
        cmd_args = []
        for inp in inputs:
            inputs_text += f"\n**{inp.get('format', 'JSON')} Input (`{inp.get('id', 'payload')}`):**\n```\n{inp.get('content', '')}\n```\n"
            cmd_args.append(f"-i {inp.get('id', 'payload')}=<path_to_{inp.get('id', 'payload')}_file>")
        inputs_section = f"## Inputs\n{inputs_text}"
        cli_command = f"dw run {' '.join(cmd_args)} -f <script_file_path>"
    else:
        # Fallback
        input_payload = params.get('input_payload', '')
        input_format = params.get('input_format', 'JSON')
        inputs_section = f"## Inputs\n\n**{input_format} Input Payload (`payload`):**\n```\n{input_payload}\n```\n"
        cli_command = "dw run -i payload=<input_file_path> -f <script_file_path>"
    
    return inputs_section, cli_command

def dw_generate_transform_from_expected(params: dict) -> str:
    """Prompt: Given input payload + expected output → generate, execute, verify DataWeave script autonomously."""
    prompt = params.get('prompt', '')
    expected_output = params.get('expected_output', '')
    output_format = params.get('output_format', 'JSON')
    max_retries = int(params.get('max_retries', '3'))
    auto_recover = params.get('agent_auto_recover', 'true').lower() == 'true'

    inputs_section, cli_command = _build_inputs_section(params)

    if not auto_recover:
        # Simple non-agentic prompt — just generate the script
        return f"""You are a DataWeave 2.0 expert.

{inputs_section}

And this {output_format} expected output:
{expected_output}

User Instructions: {prompt}

Write a DataWeave 2.0 script to transform the inputs into the expected output. Output ONLY the DataWeave script inside a ```dataweave markdown code block."""

    provider = params.get('provider', '')
    if provider == "claude":
        tool_hint = "`Write` or `Edit`"
    elif provider == "antigravity":
        tool_hint = "`write_to_file` or `edit_file`"
    elif provider == "copilot" or provider == "codex":
        tool_hint = "`fs_write_file` or `workspaceWrite`"
    else:
        tool_hint = "native filesystem write tool"

    return f"""You are a DataWeave 2.0 expert agent. Your goal is to write a DataWeave script to achieve the user's instructions.
You have the ability to run shell commands to test your script using the DataWeave CLI (`dw`).

{inputs_section}

**{output_format} Expected Output:**
```
{expected_output}
```

**User Instructions:** {prompt}

## Your Autonomous Workflow

You MUST follow this exact loop. Do NOT stop after just generating a script.
You MUST execute and verify it yourself. You have up to {max_retries} attempts.

**For each attempt:**

### Step 1 — Generate
Write a DataWeave 2.0 script that transforms the input(s) into the expected output.

### Step 2 — Execute
Save your script to a temporary `.dwl` file and save the inputs to 
temporary files (use the appropriate extension: `.json`, `.xml`, `.csv`, etc.).

CRITICAL NOTE ON FILE CREATION: Because writing complex JSON/XML/DataWeave scripts via shell commands (like `echo`, `cat`, or `powershell -Command`) can often fail due to complex quoting and escaping rules, PREFER using your native filesystem write/edit tool ({tool_hint}) to create and update the `.dwl` and input payload files safely.

Then execute the script using the DataWeave CLI:

```bash
{cli_command}
```

The `dw` CLI is already installed and available in PATH.

### Step 3 — Verify
Compare the actual output from Step 2 against the expected output above.
Ignore insignificant whitespace differences (trailing newlines, indentation).
Focus on whether the data content and structure match.

### Step 4 — Decide
- **If the output matches** the expected output: Stop iterating. Present the
  final working script to the user in a ```dataweave code block. Confirm that
  verification passed and mention which attempt succeeded.
- **If the output does NOT match** (or execution errored): Analyze the
  difference or error, adjust your script, and go back to Step 1 for the next
  attempt.

## Important Rules

1. You MUST actually execute the script yourself using the shell — do NOT skip execution.
2. You MUST compare the output yourself — do NOT ask the user to verify.
3. If you reach {max_retries} attempts without a match, stop and present your best
   script along with the actual output and a summary of what didn't match.
4. Always present the final DataWeave script inside a ```dataweave markdown code block.
5. After each execution, briefly report: attempt number, whether it passed or
   failed, and if failed, what the mismatch or error was.
6. Be efficient — analyze errors carefully and make targeted fixes rather than
   rewriting from scratch each time."""


def dw_generate_input_from_transform(params: dict) -> str:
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
