# OpenAI chatbot integration report

## Baseline and branch

| Item | Value |
| --- | --- |
| Feature branch | `feature/openai-chatbot` |
| Worktree | `/Users/javencuff/Developer/true-lengths-openai-chatbot` |
| Verified application baseline | `64897241f1508d3ca115bedd60fa6b7c271b33e8` |
| Baseline subject | Stop the public directory from publishing private avatar URLs. |
| Independent review commit | `38a2196339ae2c9f821620c97bdc406e2d3d0d7f` |
| Independent review reference | `OPENAI_INDEPENDENT_VERIFICATION.md` |
| Implementation commit SHA | `902b97a684f6fd01dcdc3e862555a30c704272a8` |
| Reliability commit SHA | `2259bddeaa17a310c30a72c8a085c95f97ed8110` |
| Remediation commit SHA | `2fa1b6b81f70fcd2097f076b96156642df21ce15` |
| Review target | tip of `feature/openai-chatbot` |

The current checkout at `/Users/javencuff/Developer/True-lengths-` remained on `chore/overnight-hardening-20261215` with its uncommitted work untouched. The pending `security/public-directory-avatar` worktree was not modified. This branch now includes the relative private-avatar URL contract and keeps the approved public-directory avatar filter from `6489724`.

Nothing was merged to `main`. Nothing was deployed. Production data, IAM, branch protection, gift-card purchasing, and API billing were not changed. Spending limits were not raised automatically.

## Remediation of independent review findings

- Shared caching of personalized AI replies is disabled. Salon-wide cache stores only verified public FAQ answers.
- FAQ routing uses precise intent classification. Hair-care, appointment preparation, product, and service-fit questions go to the configured provider.
- Missing or zero provider usage keeps the monthly reservation and is not recorded as confirmed zero-cost consumption.
- Marketing copy honors `AI_MAX_OUTPUT_TOKENS`.
- Monthly budgets are separate for user, salon, and application. Defaults: `$1` user, `$5` salon, `$100` application. Global alerts log at 50%, 75%, and 90%.
- Non-FAQ customer provider failures now return the mapped error contract. Straightforward FAQ answers remain available without a paid call.
- Private avatar uploads store relative `/api/avatars/{uid}` paths. Public directory filtering still drops private avatar URLs.

## Implemented functionality

- Official OpenAI Node.js SDK (`openai` 7.80.0) using the Responses API.
- Default runtime: `AI_PROVIDER=openai`, `OPENAI_MODEL=gpt-6-luna`, `OPENAI_REASONING_EFFORT=low`, `store: false`.
- Gemini remains an optional provider behind the same generate interface. Paid fallback occurs only when `AI_FALLBACK_PROVIDER` is set.
- Existing `/api/ai/customer-assistant`, `/api/ai/owner-assistant`, and `/api/marketing/copy` contracts stay in place.
- Customer assistant answers straightforward services, prices, hours, booking instructions, published stylists, navigation, and the signed-in customer's own appointments from verified salon data.
- Owner assistant keeps appointment and revenue summaries and adds salon-scoped retention counts, upcoming appointment counts, and low-stock inventory aggregates.
- Business-changing actions are not available as tools. Owner prompts state that a human must approve any change in the app.
- Optional Secret Manager resource names can supply a key when the environment variable is empty.

## Architecture overview

```
Browser chat UI
  -> Express /api/ai/*  (Firebase ID token, revocation check)
    -> authorize active profile + explicit salonId
    -> precise customer FAQ from verified Firestore catalog
    -> otherwise reserve request quota + user/salon/app monthly spend
    -> load minimized role context
    -> provider interface
         openai: Responses API, gpt-6-luna, low reasoning
         gemini: existing Generate Content API, only if selected
    -> sanitize untrusted model text
    -> record verified tokens and estimated cost, or keep the reservation
```

## Files changed in this remediation

- `.env.example`
- `.github/workflows/ci.yml`
- `docs/ai-assistants.md`
- `package.json`
- `server.ts`
- `src/lib/avatarUpload.ts`
- `src/server/ai/budget.ts`
- `src/server/ai/cache.ts`
- `src/server/ai/config.ts`
- `src/server/ai/faq.ts`
- `src/server/ai/geminiProvider.ts`
- `src/server/ai/openaiProvider.ts`
- `src/server/ai/usage.ts`
- `src/server/assistant.ts`
- `src/server/avatarAccess.ts`
- `src/server/marketing.ts`
- `tests/assistantClient.test.ts`
- `tests/avatarAccess.test.ts`
- `tests/avatarUpload.test.ts`
- `tests/independentRemediation.test.ts`
- `tests/openaiBudget.emulator.mjs`
- `tests/openaiBudget.test.ts`
- `tests/openaiChatbot.test.ts`
- `tests/openaiFaq.test.ts`
- `tests/openaiPrivacy.test.ts`
- `tests/openaiUsage.test.ts`
- `tests/secondIndependentAudit.unit.test.ts`
- `OPENAI_INTEGRATION_REPORT.md`

## Test results

Live OpenAI credentials were not used. No successful live API test is claimed. Tests used mocked providers and isolated Firebase emulators with JDK 25.

| Check | Result |
| --- | --- |
| `npm run lint` | Pass |
| `npm run test:ai` | Pass, 54 tests |
| `npm run test:ai:rules` | Pass, 15 AI security emulator checks plus concurrent monthly budget enforcement |
| `npm run test:marketing` | Pass, 7 tests |
| `npm run test:inventory` / `test:inventory-restock` | Pass, 7 + 7 |
| `npm run test:loyalty` | Pass, 4 tests |
| `npm run test:security` | Pass, 71 tests |
| Independent audit unit tests | Pass, 44 tests |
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

New regression coverage includes synthetic cross-customer privacy checks, FAQ intent routing, omitted-usage reservation retention, marketing output limits, per-user budget rejection, and global 50/75/90 alerts.

## Security and privacy considerations

- API keys remain server-only.
- Existing `verifyIdToken(token, true)`, active-profile checks, explicit salon membership, and default-deny Firestore rules are preserved.
- `aiUsage` and `aiResponseCache` stay inaccessible to clients.
- Personalized AI replies are not cached. Appointment FAQ answers are not cached.
- Customer model context includes catalog facts and published stylists. The caller's own appointments are included only when the question is about an appointment, booking, or visit.
- Owner context is aggregated. Customer identifiers are used only on the server to count inactive clients.
- Responses API `store` is false. OpenAI may still retain abuse-monitoring logs for up to 30 days unless Zero Data Retention or Modified Abuse Monitoring is approved.
- Model output is sanitized and rendered as text.
- Gift-card purchasing remains disabled.
- Private avatar URLs stay relative. Public directory responses still omit private avatar paths and download tokens.

## Spending configuration

The OpenAI account allowance is treated as `$100` per month. The application does not raise limits automatically.

| Scope | Default | Environment variable |
| --- | --- | --- |
| Per user | `$1` / month | `AI_USER_MONTHLY_SPEND_CENTS=100` |
| Per salon | `$5` / month | `AI_SALON_MONTHLY_SPEND_CENTS=500` |
| Application | `$100` / month | `AI_APP_MONTHLY_SPEND_CENTS=10000` |

Commercial limits remain configurable through those variables. Raising them requires an explicit configuration change.

GPT-6 Luna pricing used for estimates: `$0.10` / 1M input tokens and `$0.50` / 1M output tokens. A typical paid call of 1,500 input and 300 output tokens is about `$0.0003`. The default reservation ceiling is `$0.001424`.

| Salons | Typical monthly model cost at 400 paid calls/salon | Cost if each salon reaches the `$5` cap |
| --- | --- | --- |
| 1 | about `$0.12` | `$5` |
| 10 | about `$1.20` | `$50` |
| 50 | about `$6` | `$250`, throttled by the `$100` global cap |
| 100 | about `$12` | `$500`, throttled by the `$100` global cap |

The `$5` salon cap is the single-salon pilot ceiling. The `$100` global cap remains the application ceiling. These figures exclude Firestore, Cloud Run, and tax.

## Required API configuration

1. Create an OpenAI API key with access to `gpt-6-luna`.
2. Set server-side `AI_PROVIDER=openai`, `OPENAI_MODEL=gpt-6-luna`, and `OPENAI_API_KEY`, or bind the key from Secret Manager into that environment variable.
3. Allow HTTPS egress to `api.openai.com`.
4. Optionally set `OPENAI_API_KEY_SECRET` to a Secret Manager resource if the process should fetch the key at startup. The runtime service account would then need `secretmanager.versions.access`. That IAM grant was not made in this branch.
5. Restart the Cloud Run service after configuration. Do not put the key in a `VITE_` variable.
6. Keep `AI_FALLBACK_PROVIDER` empty unless a paid Gemini fallback is explicitly approved.
7. Keep the `$100` application cap unless a later explicit configuration change is approved. Do not raise it automatically.

A configured key is not proof that OpenAI accepted it. Live verification still requires an isolated staging call.

## Remaining blockers

- No live OpenAI request was made in this session.
- Production still needs a securely configured `OPENAI_API_KEY` or Secret Manager binding.
- Authenticated chat UI was not exercised because no local Firebase session was available.
- Hosted CI has not run on `feature/openai-chatbot` because the branch was not pushed.
- `$5` per salon and `$1` per user are pilot defaults. A later multi-salon commercial rollout needs an explicit limit review; this branch does not raise them.

## Deployment and rollback plan

Deployment, when separately approved:

1. Independently review this remediated branch.
2. Configure the OpenAI key and confirm the `$1` / `$5` / `$100` monthly caps on the target Cloud Run service.
3. Deploy the new revision with the existing named Firestore database and rules. New collections `aiResponseCache` and monthly `aiUsage` spend documents are server-only.
4. Verify signed-out chat returns 401, a customer FAQ returns verified catalog data, a hair-care question reaches the model, two customers cannot share a personalized reply, and an owner summary uses salon-scoped aggregates.
5. Confirm omitted provider usage leaves the reservation in place, and that global alerts log at 50%, 75%, and 90% without raising caps.
6. Confirm private avatar uploads store `/api/avatars/{uid}` and the public directory still omits private avatar URLs.

Rollback:

1. Shift traffic back to the previous Cloud Run revision.
2. Leave Firestore rules unchanged; the new collections are already default-deny.
3. Remove or disable the OpenAI key on the rolled-back revision if it should not remain configured.
4. Do not restore production data; this feature does not rewrite salon records.

## Exact development commit SHA

Implementation commit: `902b97a684f6fd01dcdc3e862555a30c704272a8`

Reliability commit: `2259bddeaa17a310c30a72c8a085c95f97ed8110`

Independent review commit: `38a2196339ae2c9f821620c97bdc406e2d3d0d7f`

Remediation commit SHA: `2fa1b6b81f70fcd2097f076b96156642df21ce15`

Exact development commit SHA: review the tip of `feature/openai-chatbot`. The functional remediation is `2fa1b6b81f70fcd2097f076b96156642df21ce15`; later commits only record report metadata.
