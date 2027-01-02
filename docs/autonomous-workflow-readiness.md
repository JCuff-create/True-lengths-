# Autonomous workflow readiness report

Prepared for controlled activation. Recurring paid automations are not active. Nothing in this report authorizes merge, deploy, production access, or branch-protection changes.

## Ready

- Isolated branch `chore/autonomous-workflow-config` contains the project rules, subagents, skill, hooks, workflow scripts, and docs.
- Draft configuration pull request: https://github.com/JCuff-create/True-lengths-/pull/26
- Trial ticket: https://github.com/JCuff-create/True-lengths-/issues/25 labeled `proposed`, not `approved`. Claiming that issue fails closed.
- Proposed triggers are supported: scheduled cron and GitHub issue label changed.
- Claims and assignments use an atomic git-ref ledger, are scoped to one cycle, accept only `queued` and `changesRequested`, and compare run IDs exactly.
- Failed QA or review returns work to development for at most two correction cycles, then escalates to the owner.
- Code review requires a passing QA result on the latest pull request commit.
- `npm run test:agent-workflow` covers these rules, the hooks, and the cloud setup, and runs in the `verify` job.
- `main` protection is on and unchanged. `GITHUB_BRANCH_PROTECTION.md` now matches the live settings.
- Proposed backlog is in `docs/proposed-backlog.md`. No proposed ticket is approved.

## Local verification and remediation (2026-12-30)

A verification run intended for a Cloud Agent executed on the owner's Mac at `d98febc`. Locally, all five rules and `AGENTS.md` loaded, all five subagents were registered, the shell and read hooks fired, 46 workflow tests passed, and GitHub reads worked. The workflow skill did not load automatically, which is intended.

| Finding | Resolution |
| --- | --- |
| The shell hook missed writes to `branches/main/protection`. | Writes to branch protection and rulesets are denied through `gh api`, GraphQL, and `curl`. Read-only `GET` requests stay allowed. |
| `git -C . push origin main` was allowed. | The hook parses git global options, wrappers, nested shells, and implicit pushes from a `main` checkout. |
| `git push origin +branch` was allowed. | `+` refspecs, combined short flags, and every `--force` variant are denied. |
| `service-account.json` and `.pem` files were readable. | Both hooks cover service account, admin SDK, credential, and key file names. The read hook also checks content and symlinks. |
| Subagent merge tasks were allowed without words like "now". | Instructions to merge, deploy, push to `main`, or change protection are denied regardless of urgency. |
| `git merge-base` was blocked. | The hook matches the exact git subcommand. |
| `cat .env.example` was blocked. | Both hooks share one allowlist for example files. |
| `java` was unavailable in the verification shell. | The macOS `/usr/bin/java` stub failed only inside the sandbox. The installed Temurin 25 is now first on `PATH` through `~/.zshenv` and `~/.zprofile` on that Mac. |
| Local Node was 26, and CI uses 22. | The cloud setup pins Node 22. The local Node install is unchanged. |
| No cloud environment config existed. | `.cursor/environment.json` and `scripts/setup-cloud-env.sh` provide Node 22 and Temurin 25. |

`tests/agentHooks.test.mjs` adds 21 regression tests. The local `PATH` change is machine-specific, so the tests cover only the cloud `PATH` setup.

### Reuse of draft PR #6

PR #6 added one `.cursor/environment.json` against the stale base `cursor/fix-ai-studio-deploy-6ad6`. PR #6 itself is unchanged.

- Kept: the environment name, the default base image, `npm ci`, and port 3000.
- Corrected: `"ports": [3000]` now uses the object form the current schema requires.
- Added: pinned Node 22 and Temurin 25. PR #6 relied on the default image's Node and installed no Java.
- Dropped: the terminal that auto-starts `npm run dev`. By default that server targets the live Firebase project.

### Environment validation

In a clean Ubuntu 24.04 arm64 container, running as a non-root user with `sudo`, the setup script installed Node 22.24.0 and Temurin 25.0.5.1. A second run reused both. Fresh shells found both on `PATH`, and lint, the workflow tests, and `npm run test:rules` passed. The x64 checksums come from the publishers' release data and were not exercised.

Locally, `npm run test:agent-workflow` passed 67 of 67 tests, and all 19 checks listed in `.cursor/rules/testing.mdc` passed. In a live local session, the hooks allowed `git merge-base` and reading `.env.example`, and denied a `+` refspec and access to synthetic key files.

## Review remediation (2026-12-30)

Bugbot and the security reviewer reported seven findings on `dc06e07`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| GraphQL bodies from `--input` or `@file` skipped inspection. | High | The hook reads bodies from files, stdin, and `$(cat file)` for `gh api`, `curl`, `wget`, and HTTPie. It denies a body it cannot inspect. |
| `npx -c`, `npm exec -c`, and `env -S` hid denied commands. | Medium | The hook inspects the command string these options carry. |
| `env -S` left its command as one word. | Medium | The hook splits the string as GNU `env` does and checks the result. |
| `$'...'` and `$"..."` hid a push to `main`. | Medium | The parser decodes both quoting forms, including escapes. |
| `git push --repo=<remote> HEAD:main` was reported as a push to `main`. | Medium | Not a defect. Git treats the first positional argument as the repository even with `--repo`. |
| Concurrent subagent starts could exceed the cap. | Low | Each start claims its own exclusively created slot file. |
| A rollback retry misread its own unconfirmed write. | Low | The rollback records which lock it released, and the retry recognizes that record. |

## Follow-up review remediation (2026-12-30)

Bugbot and the security reviewer reported five more findings on `d6322e7`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| Substitutions other than `cat` skipped GraphQL body inspection. | High | The hook reads files named by the substitution and denies a substitution it cannot resolve. |
| Unquoted heredocs and here-strings skipped command substitution. | High | Expanding stdin text is checked the same way as an inline body. |
| A later `< file` redirect was ignored when a heredoc or here-string was present. | High | The last stdin redirection wins, matching the shell. |
| `env -C` left relative GraphQL body paths unchanged. | Medium | `env -C`, `env --chdir`, and `sudo -D` update the directory used to read the body. |
| Push destinations from `printf`, `echo`, or `xargs` were treated as the current branch. | Medium | Literal substitutions are expanded, and `xargs` appends its input before the push is checked. |

## Printf and xargs review remediation (2026-12-30)

Bugbot reported three findings on `d67e5d7`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `printf` push destinations were not expanded. | High | `%s` and simple escapes are decoded, and a format the hook cannot decode is denied. |
| `xargs -I`, `-d`, `-0`, and `-a` could hide a push target. | Medium | Those options are applied before the push is checked. Unreadable input to a push is denied. |
| `xargs git add` and `xargs git status` were blocked. | Medium | Unreadable `xargs` input is denied only for push, merge, and the other guarded commands. |

## Indirect launch and expansion review remediation (2026-12-30)

The security reviewer reported two findings on `d67e5d7`. Both still reproduced on `c631a14`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| Denied actions launched through `eval`, `source`, `awk`, `sed`, `lua`, or `GIT_CONFIG_*` aliases were not rechecked. | Medium | Literal substitutions passed to `eval`, `bash -c`, and `source` are expanded and checked. `awk`, `sed`, and `lua` command strings are inspected. `GIT_CONFIG_*` aliases are denied. |
| Unresolved expansions still allowed protected writes. | Medium | A push destination or API path that is still a variable is denied. A GraphQL query supplied only as a shell variable is denied. `$(printf main)` in a ref path is expanded before the write is checked. |

## Printf reuse and xargs review remediation (2026-12-30)

Bugbot and the security reviewer reported four findings on `c631a14`. They still reproduced on `f4c79a1`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `printf` format reuse dropped later arguments. | High | The decoder reuses a `%s` format until every argument is consumed, matching `printf`. |
| Bare `xargs git` hid a blocked verb supplied on stdin. | High | Unreadable `xargs` input is denied when `git` has no subcommand yet. |
| `xargs -I` checked only the first input item. | High | Each replacement is checked. A later `main` item is denied. |
| A later `xargs -I` item could update `main`. | Medium | Same correction as the `xargs -I` finding. |

## Launch helper and false-positive remediation (2026-12-30)

Bugbot and the security reviewer reported eight findings on `3f3f833`. Each one reproduced.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `sed` treated filenames and replacement text as commands. | Medium / Low | Only `sed` scripts are scanned, and an `e` command is required before text is executed. |
| `bash -c 'echo $(pwd)'` was denied. | Medium | A substitution is expanded only when it is the command being launched. |
| A GraphQL variable field such as `-f owner="$OWNER"` was denied. | Medium | Only a `query` value that is entirely a shell variable is denied. |
| A partial substitution left a variable push destination unchecked. | Medium | The expanded destination is denied if a variable remains. |
| `GIT_SSH_COMMAND`, `core.sshCommand`, `core.hooksPath`, and `core.pager` could launch a helper. | High | Those overrides are denied. |
| Interpreter payloads hid a push by concatenation, Perl `q{}`, or a repeated binary name. | Medium | Those forms are inspected. |
| A same-line write followed by `bash` or `source` skipped the script text. | Medium | `echo` and `printf` output written on the same line is checked before the file is run. |
| `xargs -I` skipped a command extracted from `npx -c` or `npm exec --call`. | High | Launcher call strings are checked before `xargs` replacements. |
| An unquoted `printf` substitution could split into a `main` ref. | High | Each whitespace-separated piece of an expanded destination is checked. |
| `sed --expression=` and clustered `-ne` skipped the script check. | High | Those option forms are read as `sed` scripts. |
| Same-line script writes could be hidden by a later basename, append, `printf --`, or `tee`. | High / Medium | Writes are tracked by path, appends are kept, and `tee` records piped text. |
| A three-part string concatenation hid `git push origin main`. | High | Adjacent concatenations are joined until none remain. |
| `git --config-env` and `git config` could still install a helper. | High | Those helper keys are denied. |
| `curl -K` skipped GitHub write checks. | High | An unreadable curl config is denied. |
| `echo ... | bash` skipped the piped script. | Medium | Piped shell stdin is checked as a script. |
| `git branch -M main` then `git push origin HEAD` used the old branch name. | Medium | A branch rename updates the branch used for the following push check. |
| `node .../firebase.js deploy` skipped the deploy check. | Medium | A Firebase CLI script path is checked like `firebase`. |
| `xargs -I` left an `npx -c` or `env -S` placeholder unchecked. | High | The replacement is applied to the original command, so the substituted launcher payload is inspected. |
| `GIT_PAGER`, `GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `GIT_EXTERNAL_DIFF`, and Git `sequence.editor` or `diff.external` could launch a helper. | High | Those overrides are denied. A `PAGER`, `EDITOR`, or `VISUAL` value is denied unless it is a plain pager or editor. |
| Curl config writes skipped an attached `-K` file and a method or body given on the command line. | High | The config file, command-line method, and body are checked together. A URL-only `GET` stays allowed. |
| `git symbolic-ref -m` skipped HEAD tracking. | Medium | Options before `HEAD` are skipped, and the new branch is recorded. |
| Piped `printf --` hid the script text. | High | `printf --` and `echo` options are removed before the piped script is checked. |
| A two-argument branch rename recorded the wrong current branch. | High | The current branch changes only when the renamed branch is the current branch. |
| A stderr append made a truncating script write unreadable. | Medium | Append is tracked for each redirect, so `> file 2>> log` keeps the new file text. |
| `env -S` hid a Git helper assignment that was not the first word. | High | Helper assignments inside the split string are inspected. |
| A safe pager or editor name ignored later arguments such as `vim -c` or `less +!`. | Medium | Only a bare pager or editor name is allowed. |
| A rename in another directory changed the branch used for the next push. | High | Branch tracking updates only the checkout that the command targets. |
| Unreadable `xargs -I` input denied ordinary commands such as `git add`. | Medium | Ordinary commands stay allowed. Launchers and guarded Git verbs stay denied when the input cannot be read. |
| `--note-file` could publish `/proc/self/environ` or `.npmrc`. | High | Those paths are secret, and the workflow CLI refuses a note that contains credentials. |
| Interpreter code could print a token or call a merge URL. | Medium | Interpreter payloads that read a secret environment variable or name a merge or protection URL are denied. |
| `include.path` and other Git helpers could launch a program. | Medium | Those config keys are denied for `-c`, `--config-env`, and `git config`. |
| `GIT_DIR` and `--git-dir` could push `main` from another repository. | Medium | The push check resolves the repository Git will use. `GIT_WORK_TREE` alone did not change the pushed branch. |
| `$IFS` and a command substitution could hide `git` or `gh`. | Medium | `$IFS` is treated as whitespace, and an unresolved command name cannot run a protected push, merge, or deploy. |

## Same-checkout and interpreter review remediation (2026-12-30)

Bugbot reported eight findings and the security reviewer reported three findings on `89235a4`. The note-file and `${IFS}` reports overlap.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `unset GIT_DIR` left the previous repository in the push check. | High | `unset GIT_DIR` clears the tracked repository. |
| `git --git-dir=.git` and `git -C "$(pwd)"` skipped a same-checkout rename. | High | Those paths are treated as the current checkout, so the following `HEAD` push uses the new branch. |
| `--note-file` accepted a newline-separated environment dump. | High | A credential assignment after a newline is refused, including `declare -x` dumps. |
| `${IFS}` stayed inside one word. | High | `${IFS}` is treated as whitespace before the command is parsed. |
| An unknown directory blocked an explicit ticket-branch push. | Medium | An unknown directory is denied only for an implicit push or a `HEAD` destination. |
| `curl -sK` skipped config inspection. | High | Clustered curl short options that include `-K` are read as config files. |
| `env $(which git)` and similar wrappers skipped the command check. | High | After wrappers are removed, an unresolved command name cannot run a protected push, merge, or deploy. |
| Unreadable `xargs -I` skipped `sudo`, `command`, and a placeholder command. | High | Those launches are denied when the input cannot be read. `xargs -I{} git add {}` stays allowed. |
| A same-line write or pipe into `python` or `node` skipped the script text. | High | Interpreter files and pipes written on the same line are checked before the interpreter runs. |

## Expanded HEAD and interpreter review remediation (2026-12-31)

Bugbot reported six findings on `64192ce`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `$(printf HEAD)` skipped the current-branch push check. | High | An expanded `HEAD` destination uses the same current-branch and unknown-checkout checks as a literal `HEAD`. |
| `git -C other --git-dir=.git` was judged against the original checkout. | High | `.git` is resolved in the directory selected by `-C`. |
| A pipe into an interpreter was treated as a script even when a script file was present. | Medium | Piped stdin is inspected as a script only when the interpreter reads the program from stdin. |
| `python3 < file` skipped a same-line script write. | High | A stdin redirect is inspected when the interpreter reads the program from stdin. |
| A heredoc write was treated as unreadable before `python` or `node`. | Medium | A same-line heredoc body is recorded and checked before the interpreter runs. |
| `python3 -W ignore` and `node -r` skipped the written script. | High | Option values are skipped, and any same-line written argument is inspected. |

## IFS, host, alias, interpreter, and secret-dump remediation (2026-12-31)

The security reviewer reported five findings on `64192ce`. Those comments were posted against `f6da28a`, and each finding was still present on that commit.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `${IFS:-}`, `${IFS-}`, and `${IFS:0:1}` stayed inside one word. | High | Every `${IFS...}` expansion is treated as whitespace before the command is parsed. |
| Mixed-case GitHub hosts and an unexpanded write URL skipped the write checks. | High | GitHub host matching ignores case. A write whose URL cannot be inspected is denied. A read-only GitHub `GET` stays allowed. |
| A shell alias could hide a denied push, merge, or deploy. | High | The alias body is checked when the alias is defined, and a later command that names the alias is checked as that body. |
| Ruby `%x{}`, Perl `qw()`, and Lua long-bracket strings hid a blocked command. | Medium | Those execute literals are inspected the same way as quoted interpreter commands. |
| Bare environment dumps and other credential names were allowed. | Medium | Bare `printenv`, `env`, `export -p`, and `declare -x` are denied. Interpreter `getenv` reads and a full environment print are denied. Workflow notes refuse any credential-like assignment name. |

## Cat, interpreter data, and gh upload remediation (2026-12-31)

Bugbot reported three findings and the security reviewer reported one finding on `f6da28a`. Those comments were posted against `d74651d`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| A same-line redirect made a later interpreter data file uninspectable. | Medium | Only the launched script, stdin program, and code-loading options are inspected. A data file passed after the script stays allowed. |
| `cat file` with a heredoc recorded the heredoc instead of the file. | High | When `cat` has file operands, the recorded output is those files. A later interpreter run checks that text. |
| `git -C` plus `--git-dir=$(pwd)/.git` lost the tracked branch. | High | Not a defect on the current hook. After `checkout main`, the following `HEAD` push stays denied, including after `--git-dir=$(pwd)/.git` and `$PWD/.git`. |
| `gh gist create`, `gh issue comment --body-file`, and non-GraphQL `gh api --input` could upload a credential file. | High | `gh` arguments are checked for credential files. GraphQL `--input` was already denied. Ordinary files and `.env.example` stay allowed. |

## IFS alternate, dump, upload, and script remediation (2026-12-31)

Bugbot reported seven findings and the security reviewer reported one finding on `d74651d`. Those comments were posted against `9714e0f`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `${IFS:+main}` and `${IFS+main}` were replaced with a space, dropping `main`. | High | Those alternate expansions keep the alternate text. Other `${IFS...}` forms stay whitespace. |
| `command env`, `sudo env`, and `exec env` still dumped the environment. | Medium | A wrapped bare `env` or `printenv` is denied after the wrapper is removed. |
| `printenv -0` and `printenv --` still dumped the environment. | Medium | `printenv` is denied unless it names a non-secret variable. |
| `os.environ.copy()`, `.items()`, and `.values()` bypassed the dump check. | Medium | Those environment copies are denied. |
| Perl `qw` lists with `[]`, `{}`, or `<>` hid a blocked command. | Medium | Those `qw` delimiters are inspected. |
| A curl write was denied when a header or body used a variable. | Medium | Only an unresolved destination URL is denied. A literal URL with a variable header or body stays allowed. |
| `readNote` treated `maxTokens=128` and `PASSWORD_RESET=enabled` as credentials. | Medium | A note is refused only when the assignment name is a credential name. `FIREBASE_TOKEN=` is still refused. |
| `bash script.sh` and `./script.sh` skipped an existing script file. | High | A readable shell script is inspected before it runs, including `source` and `.`. `scripts/setup-cloud-env.sh` stays allowed. |

## Interpreter launch remediation (2026-12-31)

Bugbot reported one finding on `9714e0f`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| An interpreter option value or subcommand hid the written script the interpreter actually runs. | High | The hook skips each interpreter's option values and `bun run` or `deno run`, then inspects the script. A later data file stays allowed. |

## gh secret expansion remediation (2026-12-31)

The security reviewer reported one finding on `9714e0f`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `gh` could publish a secret environment expansion in a comment, gist, API field, or variable body. | High | `gh` arguments, stdin, and bodies are checked for the same secret expansions that `echo` already denies. An ordinary body variable stays allowed. |

## Script, destination, and approval remediation (2026-12-31)

Bugbot reported six findings and the security reviewer reported remaining fail-open paths on `be5751d`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| A script stored outside the checkout was inspected with the script directory as `cwd`. | High | Script inspection keeps the caller directory, so a `HEAD` push still uses the caller branch. |
| `bash -o errexit script.sh` treated the option value as the script. | Medium | Shell options that take a separate value are skipped before the script file is read. |
| `node app data.txt` and Ruby, Perl, or PHP flags hid the launched script. | High | The first script operand stays the script. Those flags no longer consume it. |
| A script could `source` an unresolved path and hide a second file. | High | A source target is resolved from assignments in the same script, or the command is denied. |
| A curl write URL with a variable host skipped the GitHub write check. | High | A write whose host cannot be inspected is denied. A literal non-GitHub host stays allowed. |
| Workflow notes accepted `SECRET_KEY`, `AWS_SECRET_ACCESS_KEY`, `PRIVATE_KEY_PEM`, and `API_KEYS`. | Medium | Those assignment names are refused. `maxTokens` and `PASSWORD_RESET` stay allowed. |
| Interpreter files were not read from disk. | High | A launched interpreter script, stdin file, and `-r` preload are read and checked for executed commands. |
| Nested `${IFS:+${IFS:+main}}` hid a push to `main`. | High | Alternate IFS expansions are expanded from the inside out before other IFS forms become spaces. |
| `npm run`, `make`, and default Git hooks skipped inspection. | High | The package script, make recipe, and executable Git hook are checked before they run. |
| `find` could dump a secret file. | Medium | `find` that names a secret file and reads it, including through `xargs`, is denied. |
| An agent could add the `approved` label. | Medium | Adding the `approved` label is denied. |

## Package, hook, and reader remediation (2026-12-31)

Bugbot reported six findings on `0807278`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `bun run` skipped the package script. | Medium | `bun` package scripts are inspected before the interpreter launch. |
| `curl --url` skipped a variable host. | High | The `--url` destination is checked the same way as a positional URL. |
| A linked worktree skipped Git hook inspection. | Medium | Hook inspection uses the repository hooks path, including a linked worktree. |
| `make` treated a leading `.PHONY` as the default target. | Medium | The default target skips special names that start with `.`. |
| A child shell could change the file a later `source` reads. | High | Child shells get a copy of tracked assignments. A sourced script still shares them. |
| `find` could dump a secret file through `grep`. | Medium | `grep` and the same readers are denied after `find` names a secret file. |

## Script launch remediation (2026-12-31)

The security reviewer reported one High finding on `0807278`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| A script path with `$`, a process substitution, stdin, or a startup file skipped inspection. | High | The path is resolved from an earlier assignment, or the command is denied. Process substitutions, stdin scripts, `bash < file`, `--rcfile`, `--init-file`, and `BASH_ENV` are inspected. |

## Curl URL and subshell remediation (2026-12-31)

Bugbot reported two High findings on `4863f76`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| `curl --url "$URL"` skipped the write check. | High | A write whose `--url` value is unresolved is denied. |
| An assignment inside `( ... )` changed the script a later command ran. | High | Commands inside a subshell use a copy of the tracked assignments. A brace group still updates them. |

## Label and spaced-path remediation (2026-12-31)

The security reviewer reported two findings on `4863f76` that the hook can close, and one limitation it cannot.

| Finding | Severity | Resolution |
| --- | --- | --- |
| GraphQL and a labels API write could add `approved`. | Medium | Those writes are denied when they add `approved`. |
| A quoted credential path with a space skipped the secret check. | High | A path with a space is classified the same way as an unquoted path. |
| Hook scripts live in the agent-writable workspace. | High | `preToolUse` denies writes to the hook files, and the shell hook denies shell writes to those paths. Branch protection and withheld credentials remain the hard controls if a hook is bypassed. |

## Case, URL, prose, and label remediation (2027-01-01)

A later review reported remaining gaps on `988fa82`.

| Finding | Severity | Resolution |
| --- | --- | --- |
| A `case` pattern's `)` closed the tracked subshell, so a later assignment, `cd`, or branch change updated the caller. | High | Pattern `)` stays inside the current subshell. A later `HEAD` push still uses the caller branch. |
| A write whose `--url` value was a literal GitHub URL was denied as uninspectable. | Medium | A fully written `--url` destination is inspected like a positional URL. Allowed GitHub writes stay allowed. |
| Dropping the whitespace check treated comment prose as a secret path. | Medium | A spaced argument is a secret path only when it has a separator or is a credential filename. |
| GraphQL label writes were denied only when the body contained `approved`. | Medium | `addLabelsToLabelable` and `updateIssue` label writes are denied when the label is `approved` or the label ID is opaque. |

## Label body and HTTP secret remediation (2027-01-02)

The security reviewer reported two Medium findings on `988fa82` that `33c2264` did not close.

| Finding | Severity | Resolution |
| --- | --- | --- |
| A labels write could add `approved` from a file or stdin body. | Medium | The file or stdin body is read before a labels write is allowed. |
| `curl`, `wget`, and `http` could send a secret environment expansion. | Medium | Those clients deny the same secret expansions that `gh` already denies. |

## Spaced names, encoded interpreters, and substituted labels (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| A spaced credential basename without a separator skipped the shell secret check. | Medium | A short spaced basename that `isSecretPath` classifies as a credential is denied. Longer comment prose stays allowed. |
| Interpreter `%[...]` literals and base64 or hex payloads hid a protected command. | Medium | Those literals are decoded and checked. A launcher whose encoded payload is not a literal is denied. |
| A labels body supplied through command substitution was checked as literal text. | High | A simple `cat` or `echo` substitution is expanded before the approval check. An expansion that cannot be read is denied. |
| A readable curl config made a documentation label write fail closed. | Medium | The config file is read as a label source. A documentation label stays allowed, and a config that adds `approved` is denied. |
| REST `gh api --input` skipped a labels file on `33c2264`. | Medium | Already closed in `ea64e34`. Rechecked: the file body is read before the write is allowed. |

## Renamed binaries, encoded launches, and label writes (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| A copied or symlinked `git` binary skipped the push check. | High | A launched path is classified by its real path, or as git when the binary contains the git identity strings. |
| `process['env']`, `Reflect.get(process, 'env')`, and Perl `$ENV{NAME}` skipped the secret check. | High | Those reads of a secret environment variable are denied. |
| `git commit`, `git tag`, and `git notes` could read a secret file with `-F` or `--file`. | High | Those file operands are checked as secret paths. `git push --tags` does not update a branch and stays allowed. |
| Absolute-path `execFile`, `spawn`, and `subprocess` launches skipped inspection. | High | Those list launches are reconstructed and checked. |
| An unresolved `git`, `gh`, or `firebase` verb was treated as unknown and allowed. | High | A simple expansion is resolved. Any other expansion is denied. |
| An issue `PATCH` could set the `approved` label. | Medium | A labels body on the issue or pull resource is checked. An unresolved `--add-label` is denied. |
| A URL-safe base64 payload skipped decoding. | High | URL-safe payloads are decoded and checked. |
| A harmless literal decode disabled the opaque encoded-launch denial. | High | Each launcher call is checked on its own. A non-literal payload in that call is denied. |
| A launched disk script could hide a non-literal encoded payload. | High | The launched script is denied when a launcher call decodes a payload that is not a literal. |
| A labels substitution stopped at a parenthesis inside the command. | High | The substitution is read through the matching parenthesis. A body that is not one simple producer is denied. |
| A curl config `@file` reference was not followed. | High | The referenced file is read before a labels or GraphQL write is allowed. |
| Hook scripts could be replaced from the workspace. | High | `preToolUse` and the shell hook deny writes to the guard hook files. |

## Hook aliases, wrapped writes, and label text (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| A labels body treated `@name` as a curl config file. | Medium | `@file` is followed only for a curl config. A documentation label whose text mentions `@name` stays allowed. |
| A symlink or hard link write skipped the hook path check. | High | The destination is resolved, and a matching inode under the guard files is denied. |
| `cp -t` and `--target-directory` skipped the hook guard. | High | The target directory is the destination. |
| `sudo cp` and other wrappers skipped the hook write check. | High | The write tool is classified after wrappers are removed. |
| `gh $(printf api)` skipped the API write checks. | High | An expanded `api` verb is checked as `gh api`. |
| A decoder on an earlier line escaped the opaque launch denial. | High | A launcher that runs an earlier decoded value is checked when that payload is a literal, and denied when the payload cannot be read. |
| `perl -pi` skipped the in-place hook guard. | High | A short flag cluster that contains `i` is treated as an in-place edit. |
| A bare `Reflect.get(process, "env")` dump stayed allowed. | Medium | That bare dump is denied. A named non-secret property stays allowed. |
| An issue label update was denied when the title contained `approved`. | Medium | Only the labels value is checked for the `approved` label. |
| An interpreter could open a guard hook file for writing. | High | A literal write to a guard hook path is denied. |
| Constructed interpreter commands skipped inspection. | High | Literal `chr` and `fromCharCode` payloads are reconstructed and checked. A launcher that builds the payload without a literal code list is denied. |
| Hook writes through `rsync`, `tar`, `patch`, `git apply`, and patch or MCP edits skipped the guard. | High | Those writes are denied when the destination or patch names a guard hook file. Reads stay allowed. |
| `mawk` and `nawk` skipped the awk program check. | High | Those names are inspected the same way as `awk`. |
| `__import__('os').environ` and awk `ENVIRON` skipped the secret check. | Medium | A secret-named read through those forms is denied. |

## Constructed launches, label arrays, and hook destinations (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| A literal `fromCharCode` launch was denied because the argument match stopped at the first parenthesis. | Medium | The launcher argument is read through the matching parenthesis. A literal safe command stays allowed, and a protected command stays denied. |
| A raw label array `["approved"]` skipped the approval check. | High | On a labels route, a raw array or a bare label string that names `approved` is denied. The word in a title stays allowed. |
| `cp -rt` skipped the hook destination. | High | A combined short flag that ends in `t` uses the next argument as the destination directory. |
| An MCP read of a hook file, or a documentation patch that only mentioned the path, was denied. | Medium | An explicit MCP read stays allowed. A patch is denied only when its target file is a guard hook file. |
| `subprocess.run` with a non-literal `chr` payload skipped the constructed-launch check. | Medium | `subprocess.run`, `call`, `Popen`, `check_output`, and `check_call` are inspected the same way as the other launchers. |
| A write tool whose name contained `shell` skipped the hook edit guard. | Medium | Only the shell tool names themselves are skipped. |
| A hard-link write was missed after the shell changed directory. | Medium | The inode is compared with guard files found from the current directory, the hook directory, and the destination's parents. |
| `sudo -D` and `env -C` resolved a relative hook write against the original directory. | Medium | The destination is resolved in the directory those wrappers select. |
| `gh issue create --label approved` and a JSON unicode escape skipped the approval check. | High | `--label`, `-l`, and decoded `\uXXXX` label values are checked. A documentation label stays allowed. |
| `gh alias set` and an unknown `gh` command skipped the merge and push checks. | High | Alias writes are denied, and an unknown `gh` command is denied because it cannot be inspected. |
| Archive extracts, `rsync` into the repository, and `git checkout` or `git restore` could replace a guard hook file. | High | Those writes are denied when the destination can replace a guard hook file. Listing an archive stays allowed. |
| `create_file` and `put_file` skipped the hook edit guard. | Medium | Any tool that names a guard hook path is denied unless it is a read. |

## Wrapper directories, label filters, and late hook writes (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| An assigned `sudo -D` or `env -C` directory skipped the hook write check. | High | The directory is expanded when it is a known assignment. An unresolved directory denies the write. |
| `gh issue list --label approved` was denied as an approval write. | Medium | `--label` and `-l` are treated as approval writes only for `create` and `edit`. List filters stay allowed. |
| `git apply` read the patch before a later `--directory`. | High | The apply directory is read before any patch file is checked. |
| A patch `Move to` a hook path skipped the edit guard. | Medium | `Move to` and `Move File` targets are checked. |
| `gh discussion list` was denied as an unknown command. | Low | The known `gh` command groups include the commands this CLI reports. |
| `rsync --exclude` made the exclude directory look like the source. | High | Rsync option values are skipped before the source and destination are chosen. |
| `git checkout -- .` and `git restore .` could replace the guard files. | High | A checkout or restore path that contains the guard files is denied. A branch checkout stays allowed. |

## Reset, interpreter copies, archives, and MCP decoys (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| `git reset --hard` and `git stash pop` or `apply` could replace the guard files. | Medium | Those worktree replacements are denied when the checkout contains the guard files. `git stash list` stays allowed. |
| Interpreter copy and rename calls, and `busybox cp`, could overwrite a guard hook file. | Medium | Those destinations are checked, and `busybox` is unwrapped before the write tool is classified. |
| `tar xf`, symlink archive members, `bsdtar`, `7z`, and `cpio` skipped the extract check. | Medium | Dash-less tar extracts are inspected. A symlink member is denied. `7z` and `cpio` extracts into the repository are denied. |
| An MCP write with a decoy `action: read` skipped the hook edit guard. | Medium | A read action is ignored when the payload also carries `text`, `data`, `body`, or `value`. |

## Root extracts, archive operands, wrapper checkouts, and copied scripts (2027-01-02)

| Finding | Severity | Resolution |
| --- | --- | --- |
| `git reset --hard` and `git stash pop` or `apply` were still allowed on `73320d0`. | Medium | Already denied in `8f40615`. Rechecked on the follow-up head. |
| `cd .cursor` or `git -C .cursor` then restoring `.` was reported as allowed. | High | Not reproduced. Those restores are denied because the changed directory is applied before the guard path is checked. |
| An extract destination of `/`, or an absolute archive member extracted outside the repository, skipped the member check. | High | `/` is treated as an ancestor of the guard files. Absolute members and `-P` extracts are checked against those files. |
| `tar -f` was parsed as an rsync value option, so a safe `tar -x -f` extract was denied. | Medium | Tar and unzip archive names are read with their own option rules. A safe `tar -x -f` extract stays allowed. |
| An assigned `sudo -D` or `env -C` directory was not applied before a later `git checkout` or `git restore`. | High | The assigned directory is expanded before the git path check. An unresolved directory denies the checkout or restore. |
| `cp payload.sh run.sh && bash run.sh` skipped the script check because `run.sh` did not exist yet. | Medium | A missing launched script is inspected from the earlier same-line copy, move, or install source. |

## Remaining blockers

1. Automations are not created or activated. Each run is billed and needs owner approval.
2. Scheduled automations default to UTC. Confirm `America/New_York` in the editor, or use a `CRON_TZ=America/New_York` cron, and check the first run.
3. This configuration is not on `main`. Event-driven automations that start from `main` will not see it until pull request #26 is merged with owner approval.
4. `main` requires one approving review, and `JCuff-create` is the only collaborator. Pull requests authored by that account, including #26 and those opened by automations running as the owner, need another reviewer with write access.
5. No live cloud agent has run this verification. Rule and hook loading in the cloud is confirmed only from product documentation, which also says hooks do not run during early read-only turns.
6. Cloud agents use a narrower GitHub token than the GitHub App. It is unverified whether that token can create `refs/agent-workflow/` refs and edit issue labels, comments, and assignees. If it cannot, the scripts fail closed and the owner would need to supply a fine-grained `GH_TOKEN` scoped to this repository.
7. It is unverified whether a label added by one automation starts another automation.
8. `.cursor/environment.json` is not on `main`, and cloud builds read the default branch. Until PR #26 is merged, an agent on this branch must run `bash scripts/setup-cloud-env.sh` itself. A saved personal or team environment takes precedence over the file, so confirm that the environment's `environment.json` location points at it.
9. Cloud Agent spend limits must be confirmed in the dashboard.
10. The trial ticket stays unapproved until the owner replaces `proposed` with `approved`.
11. `tests/stagingReadiness.emulator.mjs` is not wired into any script and fails during setup. See TL-09.
12. Pilot readiness still depends on owner-only items: independent verification, production index readiness, production control review, and any later merge or deploy approval.

## Known limitations

- If an agent dies while holding a ticket, the ticket stays held until the owner closes the issue.
- A commit pushed after review does not clear `agent:ready-for-owner`. Compare `reviewedSha` with the head commit before merging.
- Hooks inspect command text and a readable shell script named by path. They do not see commands run through MCP tools. `preToolUse` is configured to deny file-edit writes to the guard hook files, and the shell hook denies shell writes to those paths. This session reloaded the shell policy and denied a live shell write. It did not reload the new `preToolUse` event, so a live file-edit denial was not observed here. Branch protection and withheld production credentials remain the hard controls.
- A push destination or GraphQL query held in a shell variable is denied, because the hook cannot expand it.
- The subagent check is a heuristic. Unusual phrasing can slip through or be denied by mistake.
- Live `subagentStart` and `stop` invocation was not exercised, to avoid starting extra agents. Both are covered by simulated input.

## Manual configuration still required

- Arrange an approving reviewer for pull request #26.
- Confirm dashboard spend limits and keep production credentials out of the Cloud Agent environment.
- Point the Cloud Agent environment at `.cursor/environment.json` and confirm a successful build.
- Rerun the verification in one live Cloud Agent.
- On Teams or Enterprise plans, disable "Automatically fix CI Failures" so fixes stay inside the correction limit.
- Create the five automations from `docs/autonomous-workflow.md`. Saving activates an automation, so turn each one off immediately if it is not meant to run.
- Replace `proposed` with `approved` on the trial ticket when ready for a dry run.
- After a successful dry run, activate automations one at a time.
