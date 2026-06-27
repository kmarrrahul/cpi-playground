# Variables & Environments

## Environment Files

Live in `environments/` folder. Each `.bru` file defines variables for one environment.

```bru
vars {
  baseUrl: http://localhost:3000
  apiVersion: v1
  token: local-dev-token-placeholder
}

vars:secret [
  apiKey,
  dbPassword
]
```

Secret variables are never exported, shown in plain text, or committed to Git.

### Example Environments

**environments/local.bru:**
```bru
vars {
  baseUrl: http://localhost:3000
  apiVersion: v1
}
```

**environments/dev.bru:**
```bru
vars {
  baseUrl: https://api-dev.example.com
  apiVersion: v1
}

vars:secret [
  token
]
```

**environments/prod.bru:**
```bru
vars {
  baseUrl: https://api.example.com
  apiVersion: v1
}

vars:secret [
  token,
  apiKey
]
```

---

## Variable Scopes

| Scope | Syntax | Set With | Lifetime |
|-------|--------|----------|----------|
| Environment | `{{varName}}` | Environment `.bru` file | Persistent per env |
| Collection | `{{varName}}` | `bru.setVar()` in scripts | Collection session |
| Request | `{{varName}}` | `vars:pre-request` / `vars:post-response` | Single request |
| Process Env | `{{process.env.NAME}}` | System environment variable | System lifetime |

---

## Built-in Dynamic Variables

- `{{$guid}}` — Random UUID
- `{{$timestamp}}` — Current Unix timestamp
- `{{$isoTimestamp}}` — ISO 8601 timestamp
- `{{$randomInt}}` — Random integer

---

## Inline Request Variables

```bru
vars:pre-request {
  requestId: {{$guid}}
  timestamp: {{$timestamp}}
}

vars:post-response {
  userId: res.body.id
  authToken: res.body.token
}
```

---

## Variable API in Scripts

```javascript
// Collection-scoped variables
bru.setVar("token", res.body.access_token);
const token = bru.getVar("token");

// Environment variables (modify active environment)
bru.setEnvVar("baseUrl", "https://new-url.com");
const url = bru.getEnvVar("baseUrl");
```
