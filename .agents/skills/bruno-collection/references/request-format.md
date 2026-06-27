# Request Format: Methods, Body, Auth, Headers & Params

## HTTP Methods

The method block name IS the HTTP method. Supported: `get`, `post`, `put`, `patch`, `delete`, `options`, `head`.

```bru
get {
  url: {{baseUrl}}/resource
  body: none
  auth: inherit
}

post {
  url: {{baseUrl}}/resource
  body: json
  auth: inherit
}

put {
  url: {{baseUrl}}/resource/:id
  body: json
  auth: inherit
}

patch {
  url: {{baseUrl}}/resource/:id
  body: json
  auth: inherit
}

delete {
  url: {{baseUrl}}/resource/:id
  body: none
  auth: inherit
}
```

`options` and `head` follow the same pattern with `body: none`.

---

## Body Types

### JSON (`body: json`)
```bru
body:json {
  {
    "name": "John Doe",
    "email": "john@example.com",
    "roles": ["admin", "user"]
  }
}
```

### Form URL-Encoded (`body: formUrlEncoded`)
```bru
body:form-urlencoded {
  username: john
  password: {{password}}
  grant_type: password
}
```

### Multipart Form (`body: multipartForm`)
```bru
body:multipart-form {
  file: @file(./path/to/file.pdf)
  description: My document
  tags: important
}
```

### XML (`body: xml`)
```bru
body:xml {
  <request>
    <action>getData</action>
    <id>123</id>
  </request>
}
```

### Text (`body: text`)
```bru
body:text {
  Plain text content here.
  Can be multi-line.
}
```

### GraphQL (`body: graphql`)
```bru
body:graphql {
  query {
    users(first: 10) {
      id
      name
      email
    }
  }
}

body:graphql:vars {
  {
    "first": 10
  }
}
```

### No Body
Set `body: none` in the method block (used with GET, DELETE, HEAD, OPTIONS).

---

## Headers

```bru
headers {
  Content-Type: application/json
  Authorization: Bearer {{token}}
  Accept: application/json
  ~X-Debug: true
}
```

Each line is `key: value`. Prefix with `~` to disable (unchecked in GUI, not sent).

---

## Params

### Query Params
```bru
params:query {
  page: 1
  limit: 10
  sort: name
  ~debug: true
}
```

Appended to URL as `?page=1&limit=10&sort=name`. Disabled (`~`) params are not sent.

### Path Params
```bru
params:path {
  id: {{userId}}
  version: v2
}
```

Replaces `:id` and `:version` in the URL (e.g., `{{baseUrl}}/users/:id`).

---

## Docs Block

```bru
docs {
  # Endpoint Description

  What this request does.

  ## Parameters
  - id: User ID (path param)
  - page: Page number (query param)

  ## Response
  Returns 200 with resource object.
}
```

---

## Settings Block (optional)

```bru
settings {
  encodeUrl: true
  timeout: 30000
  followRedirects: true
  maxRedirects: 5
}
```
