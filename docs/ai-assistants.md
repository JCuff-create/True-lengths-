# Customer and owner AI assistants

Both chats call the Express backend. The default provider is OpenAI `gpt-6-luna` through the official Node.js SDK Responses API. Gemini remains available when `AI_PROVIDER=gemini`. Provider keys stay on the server. No OpenAI or Gemini key belongs in a `VITE_` variable, browser code, Git, or chat messages.

The integration is salon-scoped so the same server modules can serve hair salons, barbershops, nail salons, and other OCUS apps. Factual answers use verified Firestore catalog, public stylist, and appointment records. The assistant never invents prices, hours, or availability.

## Local development in Cursor

1. Install with `npm ci` using Node 22 (or a newer Node release that supports `--use-env-proxy`).
2. Copy `.env.example` to `.env.local` if that file does not already exist. Enter `OPENAI_API_KEY` securely in the local file. Do not overwrite existing settings. These files are ignored by Git.
3. Run `npm run dev` from the repository root. This starts **Express and Vite together** on port 3000. Running Vite alone or using `npm run preview` only serves frontend assets; it does not provide the chat API.
4. Restart the server after changing the key, provider, or model. Process-injected settings take precedence over `.env.local`, then `.env`.
5. Sign in and ask each chat a question and a contextual follow-up. Both chats send a Firebase ID token. Only active owners may use the owner advisor or Marketing copy generation.

Clear, single-intent customer questions about services, prices, hours, booking, published stylists, navigation, and the signed-in customer's own appointments are answered from verified salon data without a paid model call. Mixed-intent questions, including pricing combined with hair-care advice, go to the configured provider with the verified catalog in context. Ambiguous, advisory, hair-care, appointment-preparation, and service-fit questions also go to the provider. If the provider is unavailable, only those clear single-intent FAQ answers remain available. Salon-wide cache stores only verified public FAQ replies. Personalized model responses are never shared across customers.

The owner advisor loads salon-scoped aggregates: appointment revenue, upcoming counts, retention counts, and low-stock inventory names and quantities. Browser-supplied metrics and salon identifiers are ignored. It does not load customer names, contact details, client lists, supplier credentials, or purchasing URLs. Recommendations cannot change business records; an owner must approve any change in the salon app.

## Authentication, authorization and usage enforcement

The server uses Firebase Admin `verifyIdToken(token, true)` on every generation request, including revoked-token/disabled-user checks. It then reads the current user profile from the configured named Firestore database. Request bodies and token role claims cannot grant owner access or choose a salon. Missing profiles, pending/disabled accounts and missing/malformed salon memberships are denied. All roles require explicit salon membership.

All generation routes (`/api/ai/customer-assistant`, `/api/ai/owner-assistant`, `/api/marketing/copy`) share server-only counters in `aiUsage`. Default-deny Firestore rules prevent all client access to these counters, cached replies, and spend documents. A transaction checks and reserves both the user's and salon's minute/day allowances. Monthly salon and application spend is reserved before a paid call so concurrent requests cannot exceed the configured budget.

Default request limits remain:

| Scope | Requests per UTC minute | Requests per UTC day | Reserved units per UTC day |
| --- | --- | --- | --- |
| User | 6 | 50 | 500,000 |
| Salon | 60 | 500 | 5,000,000 |

Default monthly spend caps are `AI_USER_MONTHLY_SPEND_CENTS=100` ($1), `AI_SALON_MONTHLY_SPEND_CENTS=500` ($5), and `AI_APP_MONTHLY_SPEND_CENTS=10000` ($100). The application does not raise these limits automatically. Global spend alerts are logged at 50%, 75%, and 90% of the application cap. Missing provider usage keeps the reservation in place and is not recorded as confirmed zero-cost consumption.

FAQ answers do not reserve paid usage, so catalog and navigation questions remain available when the provider is missing, out of credits, or over budget.

## Runtime configuration

- `AI_PROVIDER`: `openai` (default) or `gemini`.
- `OPENAI_API_KEY`: server-side OpenAI key. Placeholder values are treated as missing.
- `OPENAI_MODEL`: defaults to `gpt-6-luna`.
- `OPENAI_REASONING_EFFORT`: defaults to `low`.
- `OPENAI_API_KEY_SECRET`: optional Secret Manager resource used only when `OPENAI_API_KEY` is empty.
- `AI_FALLBACK_PROVIDER`: unset by default. A paid fallback is used only when this is set explicitly.
- `GEMINI_API_KEY` / `GEMINI_MODEL`: used only when Gemini is the selected or explicit fallback provider.
- `AI_MAX_INPUT_TOKENS`, `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_HISTORY_MESSAGES`, `AI_CACHE_TTL_SECONDS`.
- `AI_INPUT_USD_PER_MILLION`, `AI_OUTPUT_USD_PER_MILLION` for estimated cost accounting.
- `AI_USER_MONTHLY_SPEND_CENTS`, `AI_SALON_MONTHLY_SPEND_CENTS`, `AI_APP_MONTHLY_SPEND_CENTS` for separate monthly budgets.
- HTTPS egress must permit `api.openai.com` for OpenAI, or `generativelanguage.googleapis.com` for Gemini.

Cloud Run can bind Secret Manager values into environment variables, which is the preferred production path. The optional `*_SECRET` loader uses Application Default Credentials and requires `secretmanager.versions.access`. This branch does not create secrets or change IAM.

Responses API calls set `store: false`. OpenAI may still retain abuse-monitoring logs for up to 30 days unless the organization is approved for Zero Data Retention or Modified Abuse Monitoring.

## Diagnose failures

The server logs only the assistant role and error code, never the key, prompt, provider request URL, or raw provider error message.

| Code | Action |
| --- | --- |
| AI_AUTH_REQUIRED | Sign in again; anonymous, expired and revoked sessions are rejected. |
| AI_OWNER_REQUIRED / AI_ACCESS_DENIED | Use an authorized active account; roles and salon membership are verified server-side. |
| AI_QUOTA_EXHAUSTED | User/salon daily allowance is exhausted; wait until midnight UTC. |
| AI_BUDGET_EXHAUSTED | Monthly salon or application spend cap is exhausted. FAQ answers remain available. |
| AI_BILLING_EXHAUSTED | The provider reported exhausted credits. FAQ answers remain available. |
| AI_INPUT_TOO_LARGE / AI_DATA_LIMIT | Start a shorter conversation or contact support about the supported analysis size. |
| AI_NOT_CONFIGURED | Set the selected provider key and restart. Customer FAQ can still answer verified salon questions. |
| AI_CONFIGURATION_ERROR | The provider rejected the request configuration; check the key, model, and API setup. |
| AI_CREDENTIALS_REJECTED | Verify key permissions and API access. |
| AI_MODEL_UNAVAILABLE | Select a model available to the key's project. |
| AI_RATE_LIMITED | Wait for the server's Retry-After interval. |
| AI_TIMEOUT / AI_NETWORK_ERROR / AI_UNAVAILABLE | Check API egress, server availability, and provider status. |
| AI_INVALID_RESPONSE | Confirm requests reach Express and that the provider returned text. |

Generated text is treated as untrusted: markup is stripped and the chat UI renders replies as text. Missing configuration for non-FAQ owner questions still returns a non-2xx error rather than a fabricated analysis.

## Checks

Run `npm run lint`, `npm run test:ai`, `npm run test:ai:rules`, `npm run test:rules`, and `npm run build`. These tests use mocked providers and local emulators. They do not call paid OpenAI or Gemini services and do not validate live credentials.

A limited live check is available as `node --import tsx scripts/openai-live-check.mjs --dry-run`. Paid requests stay blocked unless `ALLOW_LIVE_OPENAI_TEST=1` is set after explicit authorization. Use a dedicated key, synthetic prompts, and a small spending allowance.
