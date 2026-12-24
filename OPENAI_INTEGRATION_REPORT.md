# OpenAI chatbot integration report

## Baseline and branch

| Item | Value |
| --- | --- |
| Feature branch | `feature/openai-chatbot` |
| Worktree | `/Users/javencuff/Developer/true-lengths-openai-chatbot` |
| Verified application baseline | `64897241f1508d3ca115bedd60fa6b7c271b33e8` |
| Independent review commit | `38a2196339ae2c9f821620c97bdc406e2d3d0d7f` |
| Independent review reference | `OPENAI_INDEPENDENT_VERIFICATION.md` |
| Final verification commit | `2220cc77fc9cfc45b11227561d85294afcb46acb` |
| Final verification reference | `OPENAI_FINAL_VERIFICATION.md` |
| Implementation commit SHA | `902b97a684f6fd01dcdc3e862555a30c704272a8` |
| Reliability commit SHA | `2259bddeaa17a310c30a72c8a085c95f97ed8110` |
| Remediation commit SHA | `2fa1b6b81f70fcd2097f076b96156642df21ce15` |
| FAQ mixed-intent commit SHA | `703cb259c3b5d1626db045f50f1e2c36414fdf74` |
| Review target | tip of `feature/openai-chatbot` |

The current checkout at `/Users/javencuff/Developer/True-lengths-` remained on `chore/overnight-hardening-20261215` with its uncommitted work untouched. The pending `security/public-directory-avatar` worktree was not modified. Port 3000 remained owned by the scalability worktree.

Nothing was merged to `main`. Nothing was deployed. Production data, IAM, branch protection, gift-card purchasing, and API billing were not changed. Spending limits were not raised automatically. No paid OpenAI request was made.

## FAQ mixed-intent correction

Independent verification of `2220cc7` found that price wording skipped the complex-intent gate. Questions such as `How much does it cost to care for 4C hair after a silk press?` were answered as catalog FAQs.

This change:

- Restricts deterministic FAQ answers to clear, single-intent questions.
- Sends mixed-intent questions, including pricing combined with hair-care advice, to the configured provider.
- Keeps verified catalog prices in the provider context for those mixed questions.
- Leaves clear FAQ answers available when OpenAI is missing or failing.
- Does not fall back to a catalog dump for mixed-intent questions when the provider is unavailable.

## Previously preserved corrections

- Shared caching of personalized AI replies remains disabled. Salon-wide cache stores only verified public FAQ answers.
- Missing or zero provider usage keeps the monthly reservation and is not recorded as confirmed zero-cost consumption.
- Marketing copy honors `AI_MAX_OUTPUT_TOKENS`.
- Monthly budgets remain `$1` user, `$5` salon, and `$100` application, with 50/75/90 alerts.
- Private avatar uploads store relative `/api/avatars/{uid}` paths. Public directory filtering still drops private avatar URLs.

## Implemented functionality

- Official OpenAI Node.js SDK (`openai` 7.80.0) using the Responses API.
- Default runtime: `AI_PROVIDER=openai`, `OPENAI_MODEL=gpt-6-luna`, `OPENAI_REASONING_EFFORT=low`, `store: false`.
- Gemini remains an optional provider behind the same generate interface. Paid fallback occurs only when `AI_FALLBACK_PROVIDER` is set.
- Existing `/api/ai/customer-assistant`, `/api/ai/owner-assistant`, and `/api/marketing/copy` contracts stay in place.
- Owner assistant keeps appointment and revenue summaries and adds salon-scoped retention counts, upcoming appointment counts, and low-stock inventory aggregates.
- Business-changing actions are not available as tools.
- Optional Secret Manager resource names can supply a key when the environment variable is empty.

## Architecture overview

```
Browser chat UI
  -> Express /api/ai/*  (Firebase ID token, revocation check)
    -> authorize active profile + explicit salonId
    -> single-intent customer FAQ from verified Firestore catalog
    -> otherwise reserve request quota + user/salon/app monthly spend
    -> load minimized role context, including verified prices
    -> provider interface
         openai: Responses API, gpt-6-luna, low reasoning
         gemini: existing Generate Content API, only if selected
    -> sanitize untrusted model text
    -> record verified tokens and estimated cost, or keep the reservation
```

## Files changed in this FAQ correction

- `.github/workflows/ci.yml`
- `.github/workflows/security.yml`
- `docs/ai-assistants.md`
- `src/server/ai/faq.ts`
- `tests/openaiChatbot.test.ts`
- `tests/openaiFaq.test.ts`
- `scripts/openai-live-check.mjs`
- `OPENAI_INTEGRATION_REPORT.md`

Hosted CI and security workflows now also run on `feature/**` pushes.

## Test results

Live OpenAI credentials were not used. No successful live API test is claimed. Tests used mocked providers and isolated Firebase emulators with JDK 25.

| Check | Result |
| --- | --- |
| `npm run lint` | Pass |
| `npm run test:ai` | Pass, 57 tests |
| `npm run test:ai:rules` | Pass, 15 AI security emulator checks plus concurrent monthly budget enforcement |
| `npm run test:marketing` | Pass, 7 tests |
| `npm run test:inventory` / `test:inventory-restock` | Pass, 7 + 7 |
| `npm run test:loyalty` | Pass, 4 tests |
| `npm run test:security` | Pass, 71 tests |
| Independent audit unit tests | Pass, 44 tests |
| `npm run test:avatar` | Pass, 8 tests |
| `npm run test:stylist-directory` | Pass, 3 tests |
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
| `node --import tsx scripts/openai-live-check.mjs --dry-run` | Pass. Provider `openai`, model `gpt-6-luna`, no paid request |
| Unauthorized live check | Blocked with exit code 2 |

New regression coverage includes mixed pricing plus hair-care questions, mixed salon-topic questions, provider grounding with verified `$75` catalog context, and refusal to answer those mixed questions with a catalog FAQ when the provider is missing.

## Live OpenAI preparation

Configuration verified without a paid call:

- Default provider: `openai`
- Default model: `gpt-6-luna`
- Reasoning effort: `low`
- Responses API `store: false`
- Default caps: `$1` / `$5` / `$100`
- Default reservation ceiling: `1424` micros
- No `OPENAI_API_KEY` was present in this worktree environment

Prepared command, blocked until authorization:

```text
ALLOW_LIVE_OPENAI_TEST=1 OPENAI_API_KEY=... node --import tsx scripts/openai-live-check.mjs
```

The live check uses synthetic salon context only. It records verified token usage, estimated cost, and whether a missing-usage reservation is kept. Use a dedicated key and a small spending allowance.

## Security and privacy considerations

- API keys remain server-only.
- Existing `verifyIdToken(token, true)`, active-profile checks, explicit salon membership, and default-deny Firestore rules are preserved.
- `aiUsage` and `aiResponseCache` stay inaccessible to clients.
- Personalized AI replies are not cached. Appointment FAQ answers are not cached.
- Customer model context includes catalog facts and published stylists. The caller's own appointments are included only when the question is about an appointment, booking, or visit.
- Owner context is aggregated.
- Model output is sanitized and rendered as text.
- Gift-card purchasing remains disabled.
- Private avatar URLs stay relative. Public directory responses still omit private avatar paths and download tokens.

## Spending configuration

| Scope | Default | Environment variable |
| --- | --- | --- |
| Per user | `$1` / month | `AI_USER_MONTHLY_SPEND_CENTS=100` |
| Per salon | `$5` / month | `AI_SALON_MONTHLY_SPEND_CENTS=500` |
| Application | `$100` / month | `AI_APP_MONTHLY_SPEND_CENTS=10000` |

GPT-6 Luna pricing used for estimates: `$0.10` / 1M input tokens and `$0.50` / 1M output tokens.

## Required API configuration

1. Create an OpenAI API key with access to `gpt-6-luna`.
2. Set server-side `AI_PROVIDER=openai`, `OPENAI_MODEL=gpt-6-luna`, and `OPENAI_API_KEY`, or bind the key from Secret Manager into that environment variable.
3. Allow HTTPS egress to `api.openai.com`.
4. Optionally set `OPENAI_API_KEY_SECRET` to a Secret Manager resource if the process should fetch the key at startup. That IAM grant was not made in this branch.
5. Restart the Cloud Run service after configuration. Do not put the key in a `VITE_` variable.
6. Keep `AI_FALLBACK_PROVIDER` empty unless a paid Gemini fallback is explicitly approved.
7. Keep the `$100` application cap unless a later explicit configuration change is approved.

## Remaining blockers

- No live OpenAI request was made. Paid verification still needs explicit authorization, a dedicated key, and a small testing allowance.
- Production still needs a securely configured `OPENAI_API_KEY` or Secret Manager binding.
- Hosted CI has not run on this tip because the branch was not pushed in this session.
- `$5` per salon and `$1` per user remain pilot defaults.

## Deployment and rollback plan

Deployment, when separately approved:

1. Independently review this branch tip.
2. After authorization, run the gated live OpenAI check with synthetic prompts.
3. Configure the OpenAI key and confirm the `$1` / `$5` / `$100` monthly caps.
4. Deploy only after independent verification. Confirm a mixed pricing and hair-care question reaches the model, a clear price FAQ stays deterministic, and two customers cannot share a personalized reply.

Rollback:

1. Shift traffic back to the previous Cloud Run revision.
2. Leave Firestore rules unchanged.
3. Remove or disable the OpenAI key on the rolled-back revision if it should not remain configured.

## Exact development commit SHA

Implementation commit: `902b97a684f6fd01dcdc3e862555a30c704272a8`

Reliability commit: `2259bddeaa17a310c30a72c8a085c95f97ed8110`

Independent review commit: `38a2196339ae2c9f821620c97bdc406e2d3d0d7f`

Remediation commit SHA: `2fa1b6b81f70fcd2097f076b96156642df21ce15`

Final verification commit: `2220cc77fc9cfc45b11227561d85294afcb46acb`

FAQ mixed-intent commit SHA: `703cb259c3b5d1626db045f50f1e2c36414fdf74`

Exact development commit SHA: review the tip of `feature/openai-chatbot`. The functional FAQ correction is `703cb259c3b5d1626db045f50f1e2c36414fdf74`; a later commit may record this report metadata.
