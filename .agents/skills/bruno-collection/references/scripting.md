# Pre/Post Scripts & Request Chaining

## Pre-Request Script

Runs before the request is sent. Use for dynamic values, computed headers, conditional logic.

```bru
script:pre-request {
  // Set timestamp variable
  const timestamp = new Date().toISOString();
  bru.setVar("utcTimestamp", timestamp);
  
  // Modify request headers dynamically
  req.setHeader("X-Request-ID", "req-" + Date.now());
  
  // Read environment variable
  const baseUrl = bru.getEnvVar("baseUrl");
  
  // Conditional logic
  if (!bru.getVar("token")) {
    console.log("No token available — authenticate first");
  }
}
```

## Post-Response Script

Runs after response is received. Use for chaining, storing tokens, logging.

```bru
script:post-response {
  if (res.status === 200) {
    bru.setVar("userId", res.body.id);
    bru.setVar("authToken", res.headers['x-auth-token']);
  }
  
  console.log("Status:", res.status, "Time:", res.responseTime, "ms");
}
```

## Script Objects

| Object | Key Methods/Properties |
|--------|----------------------|
| `req` | `setHeader(k,v)`, `getHeader(k)`, `setBody(b)`, `getUrl()`, `setUrl(u)` |
| `res` | `status`, `body`, `headers`, `responseTime` |
| `bru` | `setVar(k,v)`, `getVar(k)`, `setEnvVar(k,v)`, `getEnvVar(k)`, `setNextRequest(name)` |
| `require` | Node.js require — use npm packages from collection `node_modules` |

## Request Chaining

Store values from one request, use in next:

**Request 1 (Login) — post-response:**
```javascript
bru.setVar("authToken", res.body.token);
bru.setVar("userId", res.body.user.id);
```

**Request 2 (Get Profile) — uses stored vars:**
```bru
get {
  url: {{baseUrl}}/users/{{userId}}
  body: none
  auth: bearer
}

auth:bearer {
  token: {{authToken}}
}
```

## Collection-Level Scripts

In `collection.bru` — run before/after EVERY request:
```bru
script:pre-request {
  // Applies to all requests in collection
  req.setHeader("X-App-Version", "1.0.0");
}

script:post-response {
  // Log all responses
  console.log(req.getUrl(), "→", res.status);
}
```

---

## Using External npm Libraries

Bruno supports `require()` in scripts — place `node_modules` in the collection root folder and install packages there.

### Setup
```bash
# In your collection root folder (where bruno.json lives):
cd /path/to/my-collection
npm init -y
npm install jsonwebtoken axios
```

### Example: JWT Assertion (RS256 signing with `jsonwebtoken`)

A real-world pattern for OAuth2 JWT Bearer flow (e.g., Salesforce Connected App, SEA Advantage):

```javascript
// In script:pre-request (request or folder.bru level)
const jwt = require("jsonwebtoken");

const currentTime = Math.floor(Date.now() / 1000);
const expirationTime = currentTime + 3600; // 1 hour

// Read private key from env (store as global env var, never hardcode)
const secret = bru.getGlobalEnvVar("JWT_PRIVATE_KEY");
if (!secret) throw new Error("JWT_PRIVATE_KEY env variable is missing.");

// Normalise PEM format if stored without headers
let privateKey = secret.trim();
if (!privateKey.includes("-----BEGIN")) {
  privateKey = `-----BEGIN RSA PRIVATE KEY-----\n${privateKey}\n-----END RSA PRIVATE KEY-----`;
}

// Build JWT payload
const payload = {
  iss: bru.getGlobalEnvVar("JWT_CLIENT_ID"),   // Issuer (Connected App consumer key)
  prn: bru.getGlobalEnvVar("JWT_SUBJECT"),      // Subject (username to impersonate)
  aud: "https://" + bru.getGlobalEnvVar("HOST"), // Audience (base URL of the target)
  exp: expirationTime
};

// Sign and store for use in request body
const token = jwt.sign(payload, privateKey, { algorithm: "RS256", noTimestamp: true });
bru.setVar("JWT_ASSERTION", token);

console.log("Generated JWT assertion for:", payload.prn);
```

**Usage in request body** (e.g., `grant_type: jwt-bearer`):
```bru
body:form-urlencoded {
  grant_type: urn:ietf:params:oauth:grant-type:jwt-bearer
  assertion: {{JWT_ASSERTION}}
}
```

### Example: HTTP calls inside scripts with `axios`

```javascript
const axios = require("axios");

const response = await axios.get("https://api.example.com/config", {
  headers: { Authorization: "Bearer " + bru.getVar("serviceToken") }
});

bru.setVar("configValue", response.data.value);
```

### Notes on External Libraries

- `node_modules` must be in the **collection root** (same level as `bruno.json`)
- Use `npm install` in the collection folder — not globally
- Supported packages: anything that runs in Node.js (no browser-only APIs)
- Keep secrets in `vars:secret` or global env vars — never hardcode in scripts
- Use `bru.getGlobalEnvVar()` for values that are shared across all environments (e.g., private keys)
