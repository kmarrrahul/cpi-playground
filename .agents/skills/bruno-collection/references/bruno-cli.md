# Bruno CLI (`bru`)

## Installation

```bash
npm install -g @usebruno/cli
```

Verify: `bru --version`

---

## Running Requests

**All `bru run` commands must be executed from the collection root** (the folder containing `bruno.json`).

### Run a Single Request
```bash
bru run 'folder/Request Name.bru'
bru run 'Request Name.bru' --env-file environments/Local.bru
```

### Run All Requests in a Folder
```bash
bru run folder-name
bru run folder-name --env-file environments/Dev.bru
```

### Run Entire Collection
```bash
bru run
bru run --env-file environments/Prod.bru
```

### Run with Inline Environment Variables
```bash
bru run --env-file environments/Local.bru --env-var "baseUrl=http://localhost:8080" --env-var "token=abc123"
```

`--env-var` overrides any matching variable from the environment file.

---

## Output Formats

```bash
# Default: human-readable console output
bru run --env-file environments/Local.bru

# JSON output (for scripting / CI parsing)
bru run --env-file environments/Local.bru --output results.json --format json

# JUnit XML (for CI test reporting)
bru run --env-file environments/Local.bru --output results.xml --format junit
```

---

## Key CLI Flags

| Flag | Description |
|------|-------------|
| `--env-file <path>` | Environment `.bru` file (relative to collection root) |
| `--env-var "key=value"` | Override/add environment variable |
| `--output <file>` | Write results to file |
| `--format <fmt>` | Output format: `json` or `junit` |
| `--insecure` | Skip SSL certificate verification |
| `--tests-only` | Run only requests that have tests/assertions |
| `--bail` | Stop on first failure |
| `--cacert <path>` | Custom CA certificate |
| `-r, --recursive` | Run requests recursively in subdirectories |

---

## Validation & Troubleshooting

Running any `bru run` command validates the **entire collection** before executing. If any `.bru` file has syntax errors, the CLI will report them and fail.

### Validate Collection (Quick Check)
```bash
# Run any single lightweight request — this parses and validates all .bru files:
bru run 'Health Check.bru' --env-file environments/Local.bru

# Or run the full collection:
bru run --env-file environments/Local.bru
```

### Common Validation Errors

| Error | Cause | Fix |
|-------|-------|-----|
| `Could not find collection` | Not in collection root | `cd` to folder with `bruno.json` |
| `Unexpected token` / parse error | Malformed `.bru` syntax | Check block delimiters `{ }`, missing colons |
| `Environment file not found` | Wrong path to env file | Verify path relative to collection root |
| `Variable not found` | Missing env variable | Add to environment file or use `--env-var` |

### Debugging Tips
- Add `console.log()` in pre/post scripts — output appears in CLI stdout
- Use `--insecure` for self-signed certs in dev environments
- Check that `node_modules` exists in collection root if scripts use `require()`

---

## CI/CD Integration

### GitHub Actions Example
```yaml
- name: Run API Tests
  run: |
    npm install -g @usebruno/cli
    cd path/to/collection
    bru run --env-file environments/CI.bru --format junit --output test-results.xml

- name: Publish Test Results
  uses: dorny/test-reporter@v1
  with:
    name: Bruno API Tests
    path: path/to/collection/test-results.xml
    reporter: java-junit
```

### Generic CI Script
```bash
#!/bin/bash
set -e
cd "$(dirname "$0")/../my-collection"
npm install -g @usebruno/cli
bru run --env-file environments/CI.bru --format junit --output results.xml --bail
echo "All API tests passed."
```

---

## Request Execution Order

- Within a folder: ordered by `seq` value in the `meta` block (1-based)
- Folders: alphabetical order by folder name
- Use `bru.setNextRequest("Request Name")` in post-response scripts to control flow
