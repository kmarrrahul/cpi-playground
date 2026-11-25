# 🧪 SDK Integration Test Matrix

This document tracks the manual testing status of the various AI SDKs and their supported providers/authentication methods within CPI Playground.

Update the checkboxes below as new integration pathways are validated.
- `[x]` = Tested & Verified
- `[ ]` = Pending Testing

## 1. GitHub Copilot SDK
- [x] GitHub OAuth
- [x] GitHub Personal Access Token (PAT)
- [ ] OpenAI (BYOK)
- [ ] Azure OpenAI (BYOK)
- [ ] Anthropic (BYOK)

## 2. Google Antigravity SDK
- [x] Gemini API Key

## 3. Claude Agent SDK
- [ ] Amazon Bedrock (BYOK)
- [ ] Google GCP (Formerly Vertex AI)
- [ ] Anthropic Console API Key

## 4. Codex SDK
- [x] ChatGPT Subscription
- [ ] OpenAI API Key
- [ ] AWS Bedrock (Mantle Endpoint)

## Local Bruno CLI Tests

Run Copilot integration requests from the collection root with the local environment:

```powershell
bru run 'GitHub Copilot' --env-file environments\Local.bru
bru run 'Utility\Validate Token - GitHub Copilot.bru' --env-file environments\Local.bru
bru run 'Utility\List Models.bru' --env-file environments\Local.bru
bru run 'Playground Features\Run Feature - Copilot Provider.bru' --env-file environments\Local.bru
```

The `GitHub Copilot` folder runs Groovy and XSLT transformations without AI, then tests Groovy and XSLT generation prompts both with and without metadata/parameters through GitHub Copilot.
The collection reads `COPILOT_GITHUB_TOKEN` from the process environment. Keep the token out of collection and environment files.


---
*Note: Providers marked as (BYOK) rely on the Bring Your Own Keys mechanism.*
