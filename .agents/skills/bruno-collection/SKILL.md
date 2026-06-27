---
name: bruno-collection
description: Create, update, and manage Bruno API collections — scaffold new collections, add/modify requests, create sub-folders, manage environments, variables, headers, params, body, pre-request scripts, post-response scripts, tests, assertions, authentication, and documentation. Run and validate collections using the Bruno CLI. Use when a user asks to create a Bruno collection, add folders, add requests, modify .bru files, manage Bruno environments, run API tests, or work with the Bruno CLI.
---

# Bruno Collection Manager

## Purpose

Create and manage Bruno API collections. Collections are plain folders on disk — every request is a `.bru` text file, Git-friendly with no proprietary format.

---

## Collection Structure

```
my-collection/
├── bruno.json              # {"version":"1","name":"...","type":"collection"}
├── collection.bru          # Collection-level auth/headers/scripts (optional)
├── environments/
│   ├── Local.bru           # vars { baseUrl: http://localhost:3000 }
│   ├── Dev.bru
│   └── Prod.bru
├── folder-a/
│   ├── folder.bru          # Folder metadata + inherited auth
│   └── Get Resource.bru
└── folder-b/
    └── sub-folder/
        ├── folder.bru
        └── Create Item.bru
```

### Core Files

**bruno.json** — `{"version":"1","name":"My API","type":"collection","ignore":["node_modules",".git"]}`

**collection.bru** — Shared auth/headers/scripts inherited by all requests:
```bru
headers {
  Content-Type: application/json
}

auth {
  mode: bearer
}

auth:bearer {
  token: {{authToken}}
}
```

**folder.bru** — Folder metadata + inherited settings:
```bru
meta {
  name: Folder Name
}

auth {
  mode: inherit
}
```

---

## Minimal Request File

```bru
meta {
  name: Get Users
  type: http
  seq: 1
}

get {
  url: {{baseUrl}}/api/users
  body: none
  auth: inherit
}
```

---

## References (read ONLY what the task requires)

| Need | Reference File |
|------|---------------|
| HTTP methods, body types, auth modes, headers, params, settings | [references/request-format.md](references/request-format.md) |
| Auth modes (bearer, basic, apikey, OAuth2, collection/folder level) | [references/authentication.md](references/authentication.md) |
| Pre/post scripts, script objects, external npm libraries, request chaining | [references/scripting.md](references/scripting.md) |
| Variables, environments, secrets, dynamic vars | [references/variables-and-environments.md](references/variables-and-environments.md) |
| Assertions, JavaScript tests, Chai expect | [references/tests-and-assertions.md](references/tests-and-assertions.md) |
| Bruno CLI: run, validate, CI/CD, output formats, flags | [references/bruno-cli.md](references/bruno-cli.md) |

---

## Operations

### Create Collection
1. Create root folder + `environments/` subfolder
2. Create `bruno.json` with collection name
3. Optionally create `collection.bru` for shared auth/headers
4. Create at least one environment file (e.g., `environments/Local.bru`)

### Add Sub-Folder
Create directory + `folder.bru` with `meta { name: ... }` and `auth { mode: inherit }`.

### Add Request
Create `.bru` file: `meta` → method block → body → scripts/tests (as needed).

### Add Environment
Create `.bru` file in `environments/`:
```bru
vars {
  baseUrl: http://localhost:3000
  apiVersion: v1
}

vars:secret [
  token,
  apiKey
]
```

### Naming Conventions
- Files: `Get All Users.bru`, `Create Order.bru`, `Produce Event - ID-123.bru`
- `seq` in meta for ordering (1-based)
- `~` prefix to disable params/headers without deleting

---

## Validate & Run (Bruno CLI)

> **Prerequisite:** Install the Bruno CLI: `npm install -g @usebruno/cli`
> **Critical:** All `bru run` commands must be executed from the **collection root** (the folder containing `bruno.json`).

### Run a Single Request
```bash
cd /path/to/my-collection
bru run 'SubFolder/Request Name.bru' --env-file environments/Local.bru
```

### Run a Folder
```bash
bru run SubFolder --env-file environments/Local.bru
```

### Run Entire Collection
```bash
bru run --env-file environments/Local.bru
```

### Validate Collection
Running any `bru run` command validates the **entire collection** first. If any `.bru` file has syntax errors, the CLI reports them and fails before executing. This is the recommended way to check for `.bru` format errors:
```bash
bru run 'any-request.bru' --env-file environments/Local.bru
```

### Override Variables at Runtime
```bash
bru run --env-file environments/Local.bru --env-var "baseUrl=http://localhost:8080"
```

### CI/CD Output
```bash
bru run --env-file environments/CI.bru --format junit --output results.xml --bail
```

> For full CLI reference (flags, output formats, CI/CD examples), read [references/bruno-cli.md](references/bruno-cli.md).

---

## Quick Recipes (no reference needed)

### Pre-Request Script — Generate Dynamic Value
```bru
script:pre-request {
  const timestamp = new Date().toISOString();
  bru.setVar("requestTimestamp", timestamp);
  req.setHeader("X-Request-ID", "req-" + Date.now());
}
```

### Post-Response Script — Store Token for Chaining
```bru
script:post-response {
  if (res.status === 200) {
    bru.setVar("authToken", res.body.access_token);
    bru.setVar("userId", res.body.user.id);
  }
}
```

### Assertions (Declarative)
```bru
assert {
  res.status: eq 200
  res.body.success: eq true
  res.body.data.length: gt 0
  res.responseTime: lt 2000
}
```

### JavaScript Tests
```bru
tests {
  test("status is 200", function() {
    expect(res.status).to.equal(200);
  });

  test("response has data", function() {
    expect(res.body).to.have.property('data');
    expect(res.body.data).to.be.an('array');
  });
}
```

### Authentication Inheritance
Set auth once in `collection.bru`, then all requests with `auth: inherit` use it:
```bru
# In collection.bru:
auth {
  mode: bearer
}
auth:bearer {
  token: {{authToken}}
}

# In any request .bru file:
get {
  url: {{baseUrl}}/api/resource
  body: none
  auth: inherit
}
```

---

## Best Practices

- Use `{{variables}}` — never hardcode URLs/tokens
- Inherit auth from collection/folder level to avoid repetition
- Use `vars:secret` for sensitive values; `{{process.env.NAME}}` for system env
- `~` prefix to disable (not delete) params/headers
- Git-friendly filenames (hyphens and spaces only)
- Add `docs {}` block to complex requests
- Always create at least one environment file (`Local.bru`)
- Use `seq` in meta blocks to control execution order
- After creating/modifying a collection, validate with `bru run` to catch syntax errors

---

## External Reference

- **Bruno Docs**: https://docs.usebruno.com
- **Bru Language**: https://docs.usebruno.com/bru-language/overview
- **Bruno CLI**: https://docs.usebruno.com/bru-cli/overview
- **Bruno GitHub**: https://github.com/usebruno/bruno
