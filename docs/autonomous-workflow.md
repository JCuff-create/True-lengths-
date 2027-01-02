# Autonomous development workflow

This configuration coordinates True Lengths Salon OS work through five agent roles. It uses the four project rules in `.cursor/rules/` and does not authorize merge, deploy, or production changes.

`proposed` is not approval. To approve an issue, the owner removes `proposed` and adds `approved`. Issues carrying both labels are refused. Agents stop when no issue is approved.

The `approved` label is the owner's request to commit that ticket's work, push its branch, and open a draft pull request. It never authorizes merging or deploying.

## Roles

| Role | Subagent | Job |
| --- | --- | --- |
| Lead Engineering Agent | `/lead-engineering` | Review approved issues, find dependencies, assign at most two scoped tickets |
| Development Agent | `/development` | Claim one ticket, implement it in an isolated worktree, run tests, open a draft pull request |
| QA Agent | `/qa` | Independently verify the latest draft pull request commit and return failures |
| Code Review Agent | `/code-review` | Review only after QA passed on the latest commit |
| Daily Reporting | `/daily-reporting` | Summarize completed tasks, tests, outstanding issues, and pull requests |

Project subagents live in `.cursor/agents/`. Invoke one with `/lead-engineering`, `/development`, `/qa`, `/code-review`, or `/daily-reporting`.

## Schedule

Timezone: `America/New_York`. Recurring automations stay off until the owner activates them.

| Agent | When |
| --- | --- |
| Lead Engineering Agent | 7:00 AM and 9:00 PM daily |
| Daily Reporting | 6:30 AM and 5:00 PM daily |
| Development Agent | Event-driven: issue labeled `agent:queued` or `agent:changes-requested` |
| QA Agent | Event-driven: issue labeled `agent:qa` |
| Code Review Agent | Event-driven: issue labeled `agent:review` |

Cursor scheduled automations default to UTC. When creating a schedule, confirm the editor is using `America/New_York`, or use a timezone-prefixed cron such as `CRON_TZ=America/New_York 0 7 * * *`. Recheck the first live run after any daylight-saving change.

## Supported triggers

These proposed triggers are supported by Cursor Automations on GitHub:

- Scheduled / cron, including two daily times as two triggers on one automation
- GitHub issue label changed. Select the specific label and the "added" action.

QA starts from the `agent:qa` label because the development agent records the submitted commit before that label is added. A pull request trigger could fire before the submission was recorded.

Development, QA, and review stay event-driven. They do not use a recurring schedule.

## Caps and state

These values are in `.cursor/workflow/limits.json`:

- 2 active tickets (queued, in development, in QA, in review, or awaiting correction)
- 2 lead assignments per run
- 2 correction cycles per ticket
- 1 QA run and 1 code-review run per pull request revision
- 4 subagents per parent session

`scripts/agent-workflow.mjs` performs every transition. Run it without arguments for usage.

```text
(none) --assign--> queued --claim--> inProgress --submit--> qa --pass--> review --pass--> readyForOwner
                                        ^                    |              |
                                        +-- changesRequested <+-----fail----+
```

### Atomic state

Workflow state lives in an append-only ledger of git refs named `refs/agent-workflow/state/<sequence>`. Each entry is an annotated tag object holding the full state. GitHub lets only one writer create a given ref, so two concurrent transitions cannot both succeed. The loser re-reads the state and decides again, for at most five attempts. A refused claim writes no state and changes no labels.

These refs are outside `refs/heads`, so they do not appear as branches or start CI. Only accounts with write access can create them. Issue comments are informational and are never read as state, which matters because this repository is public.

`agent:*` labels mirror the ledger and fire the automation triggers. The old label is removed before the new one is added.

### Claiming

`node scripts/claim-agent-ticket.mjs <issue> <run-id>` succeeds only when all of these hold:

1. The issue is open, labeled `approved`, and not labeled `proposed`.
2. The ledger state is `queued` (cycle 0) or `changesRequested` (cycle 1 or 2).
3. The only `agent:*` label on the issue matches that state.

A claim belongs to one cycle. Earlier cycles do not block a later claim, and `submit` requires both the exact run ID and the current cycle. Run IDs are compared by exact equality.

If updating labels fails, approval is withdrawn during the claim, or a ledger write lands despite an error, the script restores the previous state and labels. If that restore lands without confirmation, the retry recognizes it and still restores the labels. After two such aborts on one ticket, a third escalates it.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. JSON state on stdout. |
| 1 | Invalid input or an unexpected GitHub error. |
| 2 | Refused. This run holds nothing new. |
| 3 | Needs attention. `SYNC_REQUIRED` means state was saved but labels were not; run `sync <issue>`. `ROLLBACK_FAILED` needs `status <issue>` and then `sync <issue>`; if the failed run still holds the ticket, close the issue or escalate with that run ID. |

## QA, review, and escalation

1. Development submits an open draft pull request against `main` from `agent/issue-<number>-<slug>`, with its full head SHA.
2. `start-qa` and `start-review` each admit one run per commit. QA and review run IDs must differ from the earlier stages.
3. Results are accepted only for the submitted SHA while it is still the pull request head. Review also requires that QA passed on that SHA.
4. A failure in cycle 0 or 1 moves the ticket to `changesRequested` and increments the cycle. QA and review failures share this limit.
5. A failure in cycle 2, or an explicit `escalate`, sets `agent:blocked` and `agent:needs-owner`, mentions `@JCuff-create`, and assigns the issue to the owner.
6. A passing review sets `agent:ready-for-owner`. Before merging, confirm that `reviewedSha` from `status <issue>` still equals the pull request head.

`readyForOwner` and `escalated` are final. To redo escalated work through agents, the owner opens and approves a new issue. If an agent dies while holding a ticket, the ticket stays held until the owner closes the issue, which frees its slot.

## One-time repository setup

1. Create the labels:

```bash
node scripts/setup-agent-workflow-labels.mjs
```

The labels already exist. Rerunning the script is safe.

2. Confirm Cloud Agent spend limits before activating any automation.
3. Keep the current `main` protection unchanged: required checks `verify` and `security`, one approving review, no force-push.

## Activate and deactivate repository controls

### Project rules

- Activate: keep the `.mdc` files in `.cursor/rules/` with `alwaysApply: true`.
- Deactivate: turn a rule off in Customize → Rules.

### Subagents

- Activate: keep the files in `.cursor/agents/`.
- Deactivate: turn the subagent off in Customize, or remove its file.

### Workflow skill

- Activate: keep `.cursor/skills/salon-os-workflow/SKILL.md` and invoke `/salon-os-workflow`. It does not load on its own.
- Deactivate: turn the skill off in Customize → Skills.

### Hooks

- Activate: keep `.cursor/hooks.json` and `.cursor/hooks/`. Cloud agents load command hooks from the checked-out repository.
- Deactivate: turn the hooks off in Customize → Hooks, or remove the matching entries from `.cursor/hooks.json`.

The decisions live in `.cursor/hooks/policy.mjs`. The guard hooks fail closed.

| Hook | Denies | Allows |
| --- | --- | --- |
| `preToolUse` | Writes, replacements, and deletes aimed at `.cursor/hooks.json` or a file under `.cursor/hooks/`. | Reads and edits of other files. |
| `beforeShellExecution` | Merges, pushes to `main`, force pushes, writes to branch protection or rulesets, deploys, production Firestore changes, and access to credential files or tokens. This includes `git -C`, `GIT_DIR`, `--git-dir`, wrappers such as `sudo`, `npx -c`, `npm exec --call`, and `env -S`, `bash -c`, `eval`, `source` of a process substitution, `awk`, `sed`, `lua`, `GIT_CONFIG_*` aliases, Git helper environment variables and helper config, `xargs -I` into those launchers, `$IFS`, `${IFS}`, and other IFS parameter expansions, shell aliases, mixed-case GitHub hosts, `$'...'` quoting, and command substitution. A same-line `echo`, `printf`, heredoc, stdin redirect, or pipe into `python`, `node`, or another interpreter is checked before that interpreter runs when that text is the program. `cat` with file operands records those files, even when a heredoc is also present. `gh` cannot upload a credential file. Bare `printenv`, `env`, `export -p`, and `declare -x` dumps are denied, as are interpreter reads of secret environment variables. Workflow note files cannot be credential files or environment dumps, including newline-separated `env` output and other credential assignments. GraphQL bodies from files or stdin are read and checked, including substitutions, a later stdin redirect, and `env -C`. A body, push destination, or API path that cannot be inspected is denied. A launched shell or interpreter script is read from disk, including option values that precede the script. A script keeps the caller directory. `npm run`, `bun run`, and `make` inspect the script or recipe they run, including a Makefile whose first line is `.PHONY`. An executable Git hook is inspected before `commit`, `push`, or `merge`, including hooks in a linked worktree. Nested `${IFS:+...}` expansions are expanded before the push destination is checked. A write URL whose host cannot be inspected is denied, including `curl --url` when the value is an unresolved variable. An assignment inside `( ... )` does not change the file a later command runs. An assignment inside `{ ... }` does. A `case` pattern's `)` does not close that subshell. A child shell cannot hide the file a later `source` reads. `find` cannot dump a secret file through `grep` or `xargs`, and agents cannot add the `approved` label, including through GraphQL label IDs or a labels API write from a file or stdin. `curl`, `wget`, and `http` cannot send a secret environment expansion. A quoted credential path with a space is still a secret path, including a short spaced credential basename such as a service account or adminsdk name. Ordinary comment text that mentions a credential name stays allowed. A labels write expands a simple command substitution before the approval check. A readable curl config does not block a documentation label write. Interpreter percent literals and literal base64 or hex payloads are inspected before the interpreter runs. A literal `curl --url` write to GitHub is inspected the same way as a positional GitHub URL. A renamed or symlinked `git` binary is classified as git. An unresolved `git`, `gh`, or `firebase` verb is expanded when it is a simple assignment or `printf`, and denied otherwise. `git commit`, `git tag`, and `git notes` cannot read a secret file through `-F` or `--file`. Interpreter reads of `process['env']`, `Reflect.get(process, 'env')`, and Perl `$ENV{NAME}` are denied, and absolute-path `execFile`, `spawn`, and `subprocess` launches are inspected. A labels write is denied for an issue `PATCH` whose body sets `approved`, for an unresolved `--add-label`, and for a curl config that loads the label body from another file. A command substitution in a labels body is denied when it is not one simple producer. A launched script path is resolved from an earlier assignment, or the command is denied. Process substitutions, `source /dev/stdin`, `bash /dev/stdin`, `python3 /dev/stdin`, and `bash < file` are inspected from the command text. `--rcfile`, `--init-file`, and `BASH_ENV` are inspected before the shell runs. Shell writes to the guard hook files are denied, including a write through a symlink or hard link, `cp -t`, a wrapped `cp`, `perl -pi`, and an interpreter that opens a guard file for writing. A labels body is checked for the `approved` label value, and ordinary text that mentions `@name` or the word `approved` stays allowed. A bare `Reflect.get(process, "env")` dump is denied. `gh` with an expanded `api` verb is checked as an API write. A launched script that decodes a payload and then passes the result to a process launcher is checked when that payload is a literal, and denied when the payload cannot be read. `mawk` and `nawk` programs are inspected like `awk`. Literal `chr` and `fromCharCode` payloads are reconstructed before a launcher runs. Secret reads through `__import__('os').environ` and awk `ENVIRON` are denied. `rsync`, `tar`, `patch`, and `git apply` cannot write the guard hook files. A labels route also denies a raw array or bare label string that names `approved`. `cp -rt`, `sudo -D`, and `env -C` resolve the hook destination. A hard-link write stays denied after the shell changes directory. A literal `fromCharCode` launch is read through nested parentheses, and a non-literal `subprocess` launch is denied. An MCP read of a hook file stays allowed, and a documentation patch that only mentions the path stays allowed. `gh` label flags and JSON unicode escapes cannot add `approved`. `gh` alias writes and unknown `gh` commands are denied. Archive extracts, `rsync` into the repository, and `git checkout` or `git restore` cannot replace a guard hook file. A file tool that names a guard hook path is denied unless it is a read. An assigned wrapper directory is expanded before a relative hook write is checked. `gh` label filters on list commands stay allowed. `git apply` reads `--directory` before the patch. A patch move onto a guard hook file is denied. `rsync` option values are not treated as the source. `git checkout` or `git restore` of a directory that contains the guard files is denied. `git reset --hard` and `git stash pop` or `apply` are denied in that checkout. Interpreter copy and rename calls, and `busybox` writes, cannot replace a guard hook file. Dash-less `tar` extracts and symlink archive members are inspected. An MCP payload that carries write text is not treated as a read. An extract into `/` or of an absolute member is checked against the guard files. `tar -f` names the archive. An assigned wrapper directory is applied before a later checkout or restore. A script copied earlier on the same line is inspected before it runs. | Read-only git and GitHub inspection, including `git merge-base`, `GET` requests for branch protection, and read-only GraphQL queries, plus ordinary pushes to ticket branches. |
| `beforeReadFile` | `.env` files, credential and service account JSON, key files such as `.pem`, `.local-backups/`, and any file containing a private key. | `.env.example` and other example files. |
| `subagentStart` | `best-of-n-runner`, instructions to merge, deploy, push to `main`, force push, or change branch protection, and a fifth subagent in one session, including simultaneous starts. | Prohibitions such as "Do not merge" and questions about merge or deploy status. |
| `stop` | Nothing. It never requests a follow-up. | Every stop. |

Pass a GraphQL query inline, in a heredoc, or from an existing file that no earlier command on the same line modifies.

Hooks inspect text and a readable shell script named by path. The subagent check is a heuristic over natural language. A push destination or GraphQL query held only in a shell variable is denied because the hook cannot expand it.

## Development environment

`.cursor/environment.json` runs `bash scripts/setup-cloud-env.sh` on the default Linux image. The script installs Node 22.24.0 and Temurin 25.0.5.1+2 from checksum-pinned archives, puts both on `PATH`, sets `JAVA_HOME`, runs `npm ci`, and caches the Firestore and Storage emulators. It needs no secrets and is safe to rerun.

The environment does not start the dev server, because `npm run dev` targets the live Firebase project by default. Start it on port 3000 only after pointing the server and the client at local emulators.

To update the toolchain, change the versions and all four checksums in the script. `tests/agentHooks.test.mjs` fails if the major versions drift from CI.

On a Mac with Temurin 25 in `/Library/Java/JavaVirtualMachines`, sandboxed shells may not find Java through `/usr/bin/java`. Put the JDK on `PATH` in `~/.zshenv`:

```bash
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-25.jdk/Contents/Home
export PATH="$JAVA_HOME/bin:$PATH"
```

## Activate and deactivate each automation

Do not activate these until the owner approves paid recurring runs. Create each automation in Cursor Automations, then use **Save and activate** only after that approval.

| Automation | Trigger | What it does |
| --- | --- | --- |
| Lead Engineering Agent | Daily at 7:00 AM and 9:00 PM America/New_York | Review `approved` issues and assign queued tickets |
| Development Agent | Issue label `agent:queued` or `agent:changes-requested` added | Claim one ticket, implement, test, open or update a draft pull request |
| QA Agent | Issue label `agent:qa` added | Independently test the submitted commit |
| Code Review Agent | Issue label `agent:review` added | Review only after QA passed on the latest commit |
| Daily Reporting | Daily at 6:30 AM and 5:00 PM America/New_York | Write the daily status summary |

Each automation prompt should tell the agent to follow its file in `.cursor/agents/` and to stop if that file is missing. The code review automation performs the caller steps itself: `start-review`, review, then `review`.

Leave pull request approvals disabled. Turn off pull request creation for every automation except development. Enable pull request comments for QA and review. Disable memories unless later approved.

- Activate one automation: Automations → open it → turn it on.
- Deactivate one automation: Automations → open it → turn it off.
- Stop the whole loop: turn off all five automations.

Deleting an automation is permanent. Prefer turning it off.

## Owner approval gates

Agents may open draft pull requests. They may not merge, push to `main`, deploy, change branch protection, or read production customer data or secrets.

QA success, review success, and a passing CI run are not merge approval.

## Tests

```bash
npm run test:agent-workflow
```

`tests/agentWorkflow.test.mjs` covers claiming, concurrency, rollback, the correction limit, and a simulated lifecycle. It uses a fake GitHub and needs no network.

`tests/agentHooks.test.mjs` runs in the same command. It covers the hooks with synthetic input and the cloud setup script with stubbed downloads.

## Manual dry run

1. Owner replaces `proposed` with `approved` on the trial issue.
2. Run `/lead-engineering`, then `/development`.
3. Run `/qa`.
4. Run `start-review`, then `/code-review` with the returned pull request and SHA, then record the verdict with `review`.
5. Run `/daily-reporting`.
6. Leave recurring automations off until that dry run looks right.
