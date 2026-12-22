# OpenAI chatbot integration report

## Baseline and branch

| Item | Value |
| --- | --- |
| Feature branch | `feature/openai-chatbot` |
| Worktree | `/Users/javencuff/Developer/true-lengths-openai-chatbot` |
| Verified application baseline | `64897241f1508d3ca115bedd60fa6b7c271b33e8` |
| Baseline subject | Stop the public directory from publishing private avatar URLs. |
| Baseline parent | `b490ffd13f354b60c93ba834a646312c7ce1a834` |
| Current `origin/main` at start | `beeba99ab976b6b67905286d20894726385992db` |
| Implementation commit SHA | `902b97a684f6fd01dcdc3e862555a30c704272a8` |
| Reliability commit SHA | `2259bddeaa17a310c30a72c8a085c95f97ed8110` |
| Development commit SHA | Recorded in the final report commit on `feature/openai-chatbot`; confirm with `git rev-parse HEAD` |

The current checkout at `/Users/javencuff/Developer/True-lengths-` remained on `chore/overnight-hardening-20261215` with its uncommitted work untouched. The pending production-remediation worktree on `security/public-directory-avatar` was not modified. This branch starts from the latest hosted-verified application commit `6489724`, which already contains the fifth-audit remediations plus the public-directory avatar fix. Uncommitted local remediations still sitting on that other worktree, including the production avatar URL contract, were left for separate review.

Nothing was merged to `main`. Nothing was deployed. Production data, IAM, branch protection, gift-card purchasing, and API billing were not changed.

## Implemented functionality

- Official OpenAI Node.js SDK (`openai` 7.80.0) using the Responses API.
- Default runtime: `AI_PROVIDER=openai`, `OPENAI_MODEL=gpt-6-luna`, `OPENAI_REASONING_EFFORT=low`, `store: false`.
- Gemini remains an optional provider behind the same generate interface. Paid fallback occurs only when `AI_FALLBACK_PROVIDER` is set.
- Existing `/api/ai/customer-assistant`, `/api/ai/owner-assistant`, and `/api/marketing/copy` contracts stay in place.
- Customer assistant answers services, prices, hours, booking instructions, published stylists, navigation, and the signed-in customer's own appointments from verified salon data.
- Owner assistant keeps appointment and revenue summaries and adds salon-scoped retention counts, upcoming appointment counts, and low-stock inventory aggregates. Customer names, phones, supplier URLs, and credentials are not sent to the model.
- Business-changing actions are not available as tools. Owner prompts state that a human must approve any change in the app.
- Hybrid FAQ path answers common customer questions without a paid call and without reserving AI quota.
- Non-sensitive customer FAQ replies can be cached per salon.
- Existing per-user and per-salon request limits remain. Monthly salon and application spend caps reserve estimated cost before generation.
- Input tokens, output tokens, and estimated cost are recorded on monthly spend documents.
- Provider 402 / exhausted credits, 429, timeouts, missing keys, and outages map to stable error codes. Customer FAQ and navigation remain available when OpenAI is missing or a paid call fails. Owner analysis still returns a clear error rather than a fabricated summary.
- Optional Secret Manager resource names can supply a key when the environment variable is empty.

## Architecture overview

```
Browser chat UI
  -> Express /api/ai/*  (Firebase ID token, revocation check)
    -> authorize active profile + explicit salonId
    -> customer FAQ / cache from verified Firestore catalog
    -> otherwise reserve request quota + monthly spend
    -> load minimized role context
    -> provider interface
         openai: Responses API, gpt-6-luna, low reasoning
         gemini: existing Generate Content API, only if selected
    -> sanitize untrusted model text
    -> record tokens and estimated cost
```

The React, TypeScript, Express, Firebase, and Cloud Run architecture is unchanged. New server modules live under `src/server/ai/`.

## Files changed

- `.env.example`
- `package.json`, `package-lock.json`
- `scripts/secret-scan.mjs`
- `server.ts`
- `src/components/customer/CustomerAIAssistant.tsx`
- `src/server/aiAccess.ts`
- `src/server/assistant.ts`
- `src/server/marketing.ts`
- `src/server/ai/types.ts`
- `src/server/ai/config.ts`
- `src/server/ai/secrets.ts`
- `src/server/ai/sanitize.ts`
- `src/server/ai/openaiProvider.ts`
- `src/server/ai/geminiProvider.ts`
- `src/server/ai/provider.ts`
- `src/server/ai/prompts.ts`
- `src/server/ai/knowledge.ts`
- `src/server/ai/faq.ts`
- `src/server/ai/cache.ts`
- `src/server/ai/budget.ts`
- `docs/ai-assistants.md`
- `tests/assistant.test.ts`
- `tests/openaiChatbot.test.ts`
- `tests/openaiBudget.test.ts`
- `tests/openaiBudget.emulator.mjs`
- `tests/aiSecurity.persistence.mjs`
- `tests/marketing.persistence.mjs`
- `tests/stagingReadiness.emulator.mjs`
- `OPENAI_INTEGRATION_REPORT.md`

## Test results

Live OpenAI credentials were not used. No successful live API test is claimed. The worktree server started on port 3010, `GET /api/health` returned 200, and an unauthenticated customer chat request returned 401 `AI_AUTH_REQUIRED`. Browser verification reached the sign-in screen. Authenticated chat UI was not exercised because no local Firebase session was available.

| Check | Result |
| --- | --- |
| `npm run lint` | Pass |
| `npm run test:ai` | Pass, 43 tests |
| `npm run test:ai:rules` | Pass, 15 AI security emulator checks plus concurrent monthly budget enforcement |
| `npm run test:marketing` | Pass, 7 tests |
| `npm run test:inventory` / `test:inventory-restock` | Pass |
| `npm run test:loyalty` | Pass |
| `npm run test:security` | Pass, 69 tests |
| `npm run test:secrets` | Pass |
| `npm run test:rules` | Pass, 168 + 8 + 13 + 7 + 2 |
| `npm run test:storage` | Pass, 4 tests |
| `npm run test:auth` | Pass, 4 tests |
| `npm run test:pilot-api` | Pass, 16 tests |
| `npm run test:third-audit-api` | Pass, 10 tests |
| `npm run test:fourth-audit-api` | Pass, 6 tests |
| `npm run test:fifth-audit-api` | Pass, 9 tests |
| `npm run audit:prod` | Pass, 0 high vulnerabilities |
| `npm run build` | Pass. Existing warning: main JS chunk about 1,262 kB |

Covered with mocks: customer and owner replies, FAQ without AI, provider selection, missing credentials, billing exhaustion, provider-outage navigation, usage accounting, budget rejection, concurrent monthly spend, response sanitization, authorization, and mobile/desktop chat layout constraints.

## Security and privacy considerations

- API keys remain server-only. Secret scanning now also looks for OpenAI key assignments.
- Existing `verifyIdToken(token, true)`, active-profile checks, explicit salon membership, and default-deny Firestore rules are preserved.
- `aiUsage` and `aiResponseCache` stay inaccessible to clients.
- Customer context includes only catalog facts, published stylist names/hours, and the caller's own appointment date, time, service, stylist, and status.
- Owner context is aggregated. Customer identifiers are used only on the server to count inactive clients.
- Passwords, tokens, payment credentials, gift-card codes, and unnecessary customer identifiers are not sent to the provider.
- Responses API `store` is false. OpenAI API data is not used for training unless the organization opts in. Default abuse-monitoring retention is up to 30 days unless Zero Data Retention or Modified Abuse Monitoring is approved.
- Model output is sanitized and rendered as text.
- No autonomous write tools were added.
- Gift-card purchasing remains disabled.

## Estimated operating costs

GPT-6 Luna standard pricing used for these estimates: $0.10 / 1M input tokens and $0.50 / 1M output tokens.

Assumptions for a typical salon month:

- About 60% of customer questions are FAQ and cost $0 in model fees.
- Remaining paid calls average 1,500 input tokens and 300 output tokens, about $0.0003 per call.
- About 400 paid calls per salon per month.

| Salons | Typical monthly model cost | Cost at default salon cap | Notes |
| --- | --- | --- | --- |
| 1 | about $0.12 | $25 | Default salon cap is the practical ceiling |
| 10 | about $1.20 | $250 | Raise `AI_APP_MONTHLY_SPEND_CENTS` above 10000 |
| 50 | about $6 | $1,250 | Default $100 application cap would throttle first |
| 100 | about $12 | $2,500 | Set salon and application caps to the approved budget |

Worst case, if every allowed salon request used the reserved token ceiling, one salon could approach roughly $21 per month before the $25 salon cap. These figures exclude Firestore, Cloud Run, and tax.

## Required API configuration

1. Create an OpenAI API key with access to `gpt-6-luna`.
2. Set server-side `AI_PROVIDER=openai`, `OPENAI_MODEL=gpt-6-luna`, and `OPENAI_API_KEY`, or bind the key from Secret Manager into that environment variable.
3. Allow HTTPS egress to `api.openai.com`.
4. Optionally set `OPENAI_API_KEY_SECRET` to a Secret Manager resource if the process should fetch the key at startup. The runtime service account would then need `secretmanager.versions.access`. That IAM grant was not made in this branch.
5. Restart the Cloud Run service after configuration. Do not put the key in a `VITE_` variable.
6. Keep `AI_FALLBACK_PROVIDER` empty unless a paid Gemini fallback is explicitly approved.
7. Raise monthly spend caps before enabling more than a few salons.

A configured key is not proof that OpenAI accepted it. Live verification still requires an isolated staging call.

## Remaining blockers

- No live OpenAI request was made in this session.
- Production still needs a securely configured `OPENAI_API_KEY` or Secret Manager binding.
- Default application spend cap of $100/month is intentionally conservative and too low for 10–100 salons.
- Uncommitted production remediations on `security/public-directory-avatar` are not part of this branch and still need their own review and integration.
- Staff appointment and formula reads remain cross-salon on the baseline; that migration was out of scope.
- Hosted CI has not run on `feature/openai-chatbot` because the branch was not pushed.

## Deployment and rollback plan

Deployment, when separately approved:

1. Review this branch against `6489724` and the pending production remediations.
2. Configure the OpenAI key and spend caps on the target Cloud Run service.
3. Deploy the new revision with the existing named Firestore database and rules. New collections `aiResponseCache` and monthly `aiUsage` spend documents are server-only.
4. Verify signed-out chat returns 401, a customer FAQ returns verified catalog data, and an owner summary uses salon-scoped aggregates.
5. Confirm a missing or exhausted provider still returns FAQ answers and a clear error for non-FAQ owner analysis.

Rollback:

1. Shift traffic back to the previous Cloud Run revision.
2. Leave Firestore rules unchanged; the new collections are already default-deny.
3. Remove or disable the OpenAI key on the rolled-back revision if it should not remain configured.
4. Do not restore production data; this feature does not rewrite salon records.

## Exact development commit SHA

Implementation commit: `902b97a684f6fd01dcdc3e862555a30c704272a8`

Reliability commit: `2259bddeaa17a310c30a72c8a085c95f97ed8110`

The exact development commit SHA is the `feature/openai-chatbot` HEAD after this report is committed. Confirm with `git rev-parse HEAD`.
