# Authentication

Auth can be set per-request, per-folder (`folder.bru`), or per-collection (`collection.bru`). Requests with `auth: inherit` use the nearest parent's auth.

## Inherit
```bru
auth {
  mode: inherit
}
```

## Bearer Token
```bru
auth {
  mode: bearer
}

auth:bearer {
  token: {{token}}
}
```

## Basic Auth
```bru
auth {
  mode: basic
}

auth:basic {
  username: {{username}}
  password: {{password}}
}
```

## API Key
```bru
auth {
  mode: apikey
}

auth:apikey {
  key: X-API-Key
  value: {{apiKey}}
  placement: header
}
```

`placement` can be `header` or `queryparams`.

## OAuth2
```bru
auth {
  mode: oauth2
}

auth:oauth2 {
  grant_type: authorization_code
  callback_url: {{callbackUrl}}
  authorization_url: {{authUrl}}
  access_token_url: {{tokenUrl}}
  client_id: {{clientId}}
  client_secret: {{clientSecret}}
  scope: read write
}
```

Supported grant types: `authorization_code`, `client_credentials`, `password`.

## No Auth
```bru
auth {
  mode: none
}
```

## Collection/Folder Level Auth

Set in `collection.bru` or `folder.bru` — all children with `auth: inherit` pick this up:
```bru
auth {
  mode: bearer
}

auth:bearer {
  token: {{authToken}}
}
```
