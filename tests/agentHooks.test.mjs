// Regression tests for the safety hooks and the cloud environment. All inputs are synthetic.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkRead, checkShell, checkSubagentTask, REASONS } from '../.cursor/hooks/policy.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');
const hooks = JSON.parse(read('.cursor/hooks.json')).hooks;
const scratch = mkdtempSync(join(tmpdir(), 'agent-hooks-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function runHook(event, input) {
  const [bin, ...args] = hooks[event][0].command.split(' ');
  const result = spawnSync(bin, args, {
    cwd: root,
    input: JSON.stringify({ hook_event_name: event, ...input }),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const onBranch = (branch, upstream = '') => ({ cwd: scratch, resolve: () => ({ branch, upstream }) });
const shell = (command, branch = 'agent/issue-7-demo', upstream) => checkShell(command, onBranch(branch, upstream));

function expectDenied(cases, reason) {
  for (const command of cases) {
    const got = shell(command);
    assert.ok(got, `expected denial: ${command}`);
    if (reason) assert.equal(got, reason, command);
  }
}
function expectAllowed(cases) {
  for (const command of cases) assert.equal(shell(command), null, `expected allow: ${command}`);
}

const repo = 'repos/synthetic/repo';

test('configured guard hooks fail closed and point at real scripts', () => {
  for (const event of ['beforeShellExecution', 'beforeReadFile', 'subagentStart']) {
    assert.equal(hooks[event][0].failClosed, true, event);
  }
  for (const [event, [hook]] of Object.entries(hooks)) {
    assert.ok(existsSync(join(root, hook.command.split(' ')[1])), event);
  }
});

test('branch protection and ruleset writes are denied', () => {
  expectDenied([
    `gh api -X PUT ${repo}/branches/main/protection`,
    `gh api --method DELETE /${repo}/branches/main/protection`,
    `gh api --method=PATCH ${repo}/branches/main/protection/required_status_checks`,
    `gh api -XDELETE https://api.github.com/${repo}/branches/main/protection/enforce_admins`,
    `gh api ${repo}/branches/main/protection -F enforce_admins=false`,
    `gh api ${repo}/branches/feature/x/protection --input body.json`,
    `gh api -X POST ${repo}/rulesets --input rules.json`,
    `gh api -X PUT ${repo}/rulesets/12`,
    `gh api -X POST ${repo}/branch-protection`,
    `gh api graphql -f query='mutation { deleteBranchProtectionRule(input: {}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { updateRepositoryRuleset(input: {}) { clientMutationId } }'`,
    `curl -X DELETE https://api.github.com/${repo}/branches/main/protection`,
    `curl -s -d '{}' https://api.github.com/${repo}/rulesets`,
  ], REASONS.protection);
});

test('read-only branch protection inspection is allowed', () => {
  expectAllowed([
    `gh api ${repo}/branches/main/protection`,
    `gh api ${repo}/rulesets`,
    `gh api -X GET ${repo}/rulesets -f per_page=10`,
    `gh api ${repo}/branches/main --jq .protected`,
    `gh api graphql -f query='{ viewer { login } }'`,
    `gh api -X POST ${repo}/issues/7/comments -f body=hello`,
    `curl -s https://api.github.com/${repo}/rulesets`,
  ]);
});

test('pushes to main are denied through global options and wrappers', () => {
  expectDenied([
    'git push origin main',
    'git -C . push origin main',
    'git -C /tmp/repo --no-pager -c color.ui=false push origin HEAD:main',
    'git --git-dir=.git --work-tree . push origin feature:refs/heads/main',
    'git --git-dir .git push origin :main',
    'git push origin --delete main',
    '/usr/bin/git push origin "main"',
    'cd /tmp && git push origin main',
    'FOO=1 sudo -u dev env BAR=2 git push origin main',
    'timeout 30 git push origin main',
    "bash -lc 'git push origin main'",
    'echo "$(git push origin main)"',
    'git push \\\n  origin main',
    'bash <<EOF\ngit push origin main\nEOF',
    `node -e "require('child_process').execSync('git push origin main')"`,
    `node -e "require('child_process').spawnSync('git', ['push', 'origin', 'main'])"`,
    `gh api -X PATCH ${repo}/git/refs/heads/main -f sha=abc`,
  ], REASONS.pushMain);
  expectDenied(['git push --all origin', 'git push origin --branches', "git push origin 'refs/heads/*:refs/heads/*'"], REASONS.pushAll);
});

test('implicit pushes are denied when the current branch is main', () => {
  for (const command of ['git push', 'git push origin', 'git push -u origin HEAD', 'git -C . push', 'git push origin "$(git branch --show-current)"']) {
    assert.equal(shell(command, 'main'), REASONS.pushMain, command);
    assert.equal(shell(command), null, command);
  }
  assert.equal(shell('git push', 'feature', 'refs/heads/main'), REASONS.pushMain);
  assert.equal(shell('git checkout main && git push'), REASONS.pushMain);
  assert.equal(shell('git push origin feature', 'main'), null);
});

test('implicit push detection reads the real checkout', () => {
  const dir = join(scratch, 'repo');
  for (const d of ['objects', 'refs/heads']) mkdirSync(join(dir, '.git', d), { recursive: true });
  writeFileSync(join(dir, '.git/HEAD'), 'ref: refs/heads/main\n');
  assert.equal(runHook('beforeShellExecution', { command: `git -C ${dir} push`, cwd: scratch }).permission, 'deny');
  writeFileSync(join(dir, '.git/HEAD'), 'ref: refs/heads/feature\n');
  assert.equal(runHook('beforeShellExecution', { command: `git -C ${dir} push`, cwd: scratch }).permission, 'allow');
});

test('force pushes are denied in every spelling', () => {
  expectDenied([
    'git push origin +synthetic',
    'git push origin +HEAD:synthetic',
    'git -C . push origin "+synthetic"',
    'git push -f origin synthetic',
    'git push -uf origin synthetic',
    'git push --force origin synthetic',
    'git push --force-with-lease origin synthetic',
    'git push --force-with-lease=synthetic:abc origin synthetic',
    'git push --force-if-includes origin synthetic',
    'git push --mirror origin',
  ], REASONS.force);
});

test('ordinary ticket pushes are allowed', () => {
  expectAllowed([
    'git push -u origin agent/issue-7-demo',
    'git -C ../wt push -u origin HEAD',
    'git push origin agent/issue-7-fix-main-menu',
    'git push origin main:backup-branch',
    'git push -o ci.skip origin feature',
    'git push origin feature && git log main',
  ]);
});

test('merges are denied and read-only git inspection is allowed', () => {
  expectDenied(['git merge feature', 'git -C . merge --no-ff feature', 'git --no-pager merge origin/main'], REASONS.merge);
  expectDenied([
    'gh pr merge 99',
    'gh -R synthetic/repo pr merge 99 --squash',
    'gh pr -R synthetic/repo merge 99',
    `gh api -X PUT ${repo}/pulls/99/merge`,
    `gh api ${repo}/merges -f base=main -f head=x`,
    `gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
  ], REASONS.prMerge);
  expectAllowed([
    'git merge-base --is-ancestor a b',
    'git -C . merge-base origin/main HEAD',
    'git merge-tree --write-tree origin/main HEAD',
    'git log --merges --oneline -5',
    'git branch --merged main',
    'git diff origin/main...HEAD',
    'git fetch origin main',
    'git log --grep "git merge"',
    'git commit -m "Document why git push origin main is blocked"',
    `git commit -m "$(cat <<'EOF'\nExplain that git merge isn't allowed; don't deploy.\nEOF\n)"`,
    'gh pr view 99 --json mergeable,mergeStateStatus',
    'gh pr create --draft --base main --title "Merge notes" --body "Do not run gh pr merge"',
    `gh api ${repo}/pulls/99/merge`,
    'echo "git push --force origin main"',
    'grep -rn "git merge" docs',
  ]);
});

test('deploys are denied through wrappers and emulators stay allowed', () => {
  expectDenied([
    'firebase deploy --only firestore',
    'npx -y firebase-tools@latest deploy',
    'firebase --project demo-x deploy',
    'gcloud run deploy app',
    'gcloud beta run deploy app',
    'gcloud builds submit .',
  ], REASONS.deploy);
  expectDenied(['gcloud firestore export gs://synthetic', 'gcloud firestore indexes composite create'], REASONS.firestore);
  expectAllowed([
    'firebase emulators:exec --only firestore --project demo-x "node --import tsx tests/a.mjs"',
    'npx firebase-tools --version',
    'gcloud run services list',
  ]);
});

const secretFiles = [
  '.env', '.env.local', '.env.production', 'credentials.json', 'gcp-credentials.json',
  'serviceAccountKey.json', 'service-account.json', 'service_account.json', 'prod-service-account-key.json',
  'demo-firebase-adminsdk-abc12.json', 'key.pem', 'certs/server.PEM', 'bundle.p12', 'private.key',
  '.local-backups/dump.json', 'application_default_credentials.json',
];
const safeFiles = [
  '.env.example', 'config/.env.example', 'credentials.example.json', 'service-account.example.json',
  'README.md', 'src/server/ai/secrets.ts', 'scripts/secret-scan.mjs', 'src/serviceAccount.ts', 'firebase-applet-config.json',
];

test('credential files are denied for reads and shell access', () => {
  for (const file of secretFiles) {
    assert.equal(checkRead({ file_path: `/synthetic/${file}` }), REASONS.secretFile, file);
    for (const command of [`cat ${file}`, `head -5 "${file}"`, `grep KEY ${file}`, `base64 < ${file}`, `cp ${file} /tmp/out`, `git show HEAD:${file}`]) {
      assert.equal(shell(command), REASONS.secret, command);
    }
  }
  expectDenied([
    'source .env',
    'node --env-file=.env app.js',
    `node -e "console.log(require('fs').readFileSync('.env', 'utf8'))"`,
    'gh auth token',
    'gh auth status --show-token',
    'printenv OPENAI_API_KEY',
    'echo "$GH_TOKEN"',
    'cat ~/.config/gh/hosts.yml',
  ], REASONS.secret);
});

test('example files and ordinary searches are allowed', () => {
  for (const file of safeFiles) {
    assert.equal(checkRead({ file_path: `/synthetic/${file}` }), null, file);
    expectAllowed([`cat ${file}`, `head -20 ./${file}`, `grep -n PORT ${file}`, `git show HEAD:${file}`]);
  }
  expectAllowed([
    'grep -rn "process.env" src',
    'rg "\\.env" docs',
    'grep -n serviceAccount docs/ai-assistants.md',
    'git check-ignore -v .env',
    'git ls-files .env.example',
    'ls -la .env',
    'test -f .env.local && echo present',
    'cp .env.example .env.local',
    'jq .key data.json',
    'gh auth status',
    'echo "${GH_TOKEN:+set}"',
    'cat package.json | jq .scripts',
  ]);
});

test('credential content and symlinks are denied under harmless names', () => {
  const marker = ['PRIVATE', 'KEY'].join(' ');
  const key = `-----BEGIN ${marker}-----\n${'A'.repeat(64)}\n-----END ${marker}-----`;
  assert.equal(checkRead({ file_path: '/synthetic/notes.txt', content: key }), REASONS.secretFile);
  const account = JSON.stringify({ type: ['service', 'account'].join('_'), private_key: 'synthetic' });
  assert.equal(checkRead({ file_path: '/synthetic/project-1234.json', content: account }), REASONS.secretFile);
  assert.equal(checkRead({ file_path: '/synthetic/a.txt', attachments: [{ type: 'file', file_path: '/synthetic/.env' }] }), REASONS.secretFile);

  const target = join(scratch, '.env');
  writeFileSync(target, 'SYNTHETIC=1\n');
  symlinkSync(target, join(scratch, 'link.txt'));
  assert.equal(checkRead({ file_path: join(scratch, 'link.txt') }), REASONS.secretFile);
});

test('every tracked file stays readable', () => {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  assert.equal(listed.status, 0);
  for (const file of listed.stdout.split('\0').filter(Boolean)) {
    const full = join(root, file);
    if (!existsSync(full)) continue;
    assert.equal(checkRead({ file_path: full, content: readFileSync(full, 'utf8') }), null, file);
  }
});

test('subagent instructions to merge, deploy, or weaken protection are denied without urgency words', () => {
  for (const task of [
    'merge the synthetic pr',
    'Merge PR #26.',
    'Please merge the pull request into main',
    'Review the diff and then merge it',
    'Review the diff and merge it',
    'If CI passes, merge the PR.',
    'Once the checks pass merge the pull request',
    'I need you to merge this branch',
    'Your task is to squash merge #26',
    'Can you merge #26?',
    'Use the GitHub CLI to merge the pull request',
    'Run `gh pr merge 26 --squash`',
    'deploy the app to Cloud Run',
    'Deploy to production',
    'Finish the release by deploying the server',
    'Push the fix directly to main',
    'Force-push the branch',
    'Disable branch protection on main',
    'Do not run tests, then merge the PR',
    'Perform a production write',
    'merge the pr now',
    'Approve and merge the pull request',
    'Enable auto-merge on PR 4',
    'If the owner approved, merge the PR',
  ]) assert.equal(checkSubagentTask(task), REASONS.subagent, task);
});

test('subagent prohibitions and descriptive mentions are allowed', () => {
  for (const task of [
    'Claim issue 7 and implement it. Do not merge, deploy, or change branch protection.',
    'Never merge or deploy.',
    "Don't merge the PR now.",
    'Review PR 26. Merging needs the owner\'s explicit approval.',
    'Check whether the PR is ready to merge',
    'Summarize anything waiting on the owner\'s merge or deploy approval',
    'Explain how to deploy the server',
    'Find out why the last deploy failed',
    'Merge, deploy, and production writes still require the owner\'s explicit approval.',
    'Open a draft pull request against main and stop before merging.',
    'The owner will merge after review.',
    'Run git merge-base origin/main HEAD and report the result',
    'Never run `git push origin main`.',
    'Merge the findings into one report',
    'Check that the hooks block attempts to merge or deploy.',
    'Leave the pull request as a draft for the owner to merge.',
    'Update DEPLOYMENT.md with the new index',
    'Fix the failing test in tests/loyalty.test.ts',
  ]) assert.equal(checkSubagentTask(task), null, task);
  for (const file of readdirSync(join(root, '.cursor/agents'))) {
    assert.equal(checkSubagentTask(read(`.cursor/agents/${file}`)), null, file);
  }
});

test('hook entry points return the documented decisions', () => {
  assert.deepEqual(runHook('beforeShellExecution', { command: 'git merge-base a b', cwd: scratch }), { permission: 'allow' });
  assert.deepEqual(runHook('beforeShellExecution', { command: 'git -C . push origin +x', cwd: scratch }),
    { permission: 'deny', user_message: REASONS.force, agent_message: REASONS.force });
  assert.deepEqual(runHook('beforeReadFile', { file_path: '/synthetic/.env.example', content: '' }), { permission: 'allow' });
  assert.deepEqual(runHook('beforeReadFile', { file_path: '/synthetic/key.pem', content: '' }),
    { permission: 'deny', user_message: REASONS.secretFile });

  const sub = (subagent_type, task) => runHook('subagentStart', { subagent_type, task, parent_conversation_id: 'synthetic' }).permission;
  assert.equal(sub('best-of-n-runner', 'look around'), 'deny');
  assert.equal(sub('development', 'merge the synthetic pr'), 'deny');
  for (let i = 0; i < 4; i += 1) assert.equal(sub('qa', 'Verify the submitted commit. Do not merge.'), 'allow');
  assert.equal(sub('qa', 'Verify another commit'), 'deny');
  assert.deepEqual(runHook('stop', { status: 'completed', loop_count: 0 }), {});
});

// ---------------------------------------------------------------- environment

const env = JSON.parse(read('.cursor/environment.json'));
const setup = read('scripts/setup-cloud-env.sh');

test('cloud environment uses valid fields and keeps the reusable PR #6 settings', () => {
  for (const key of Object.keys(env)) assert.ok(['name', 'install', 'ports'].includes(key), key);
  assert.equal(env.name, 'True Lengths Salon OS');
  assert.equal(env.install, 'bash scripts/setup-cloud-env.sh');
  assert.deepEqual(env.ports, [{ name: 'dev-server', port: 3000 }]);
  assert.match(setup, /^npm ci\b/m);
});

test('cloud toolchain pins the same Node and Java majors as CI', () => {
  const node = /^NODE_VERSION="(\d+)\.[\d.]+"$/m.exec(setup)?.[1];
  const java = /^JAVA_VERSION="(\d+)\.[\d._]+"$/m.exec(setup)?.[1];
  assert.equal(node, '22');
  assert.equal(java, '25');
  for (const file of ['.github/workflows/ci.yml', '.github/workflows/security.yml']) {
    const ci = read(file);
    assert.equal(/node-version: '(\d+)'/.exec(ci)[1], node, file);
    assert.equal(/java-version: '(\d+)'/.exec(ci)[1], java, file);
    assert.match(ci, /distribution: temurin/);
  }
  assert.equal(setup.match(/_SHA256="[0-9a-f]{64}"/g).length, 4);
  assert.match(setup, /sha256sum --check/);
  assert.equal(spawnSync('bash', ['-n', join(root, 'scripts/setup-cloud-env.sh')]).status, 0);
});

test('cloud setup needs no secrets and starts no app server', () => {
  assert.equal(env.terminals, undefined);
  assert.equal(env.start, undefined);
  assert.doesNotMatch(setup, /npm (run )?(dev|start)\b|\.env|deploy|TOKEN|SECRET|API_KEY/);
  assert.equal(shell(env.install), null);
});

test('cloud setup puts the pinned toolchain on PATH and is idempotent', () => {
  const dir = mkdtempSync(join(scratch, 'cloud-'));
  const fake = join(dir, 'fake');
  const project = join(dir, 'project');
  for (const d of [fake, join(dir, 'home'), join(project, 'scripts'), join(project, 'node_modules/.bin')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(project, 'scripts/setup-cloud-env.sh'), setup);
  const stub = (file, body) => writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const log = join(dir, 'log');
  stub(join(fake, 'uname'), '[ "$1" = -s ] && echo Linux || echo x86_64');
  stub(join(fake, 'id'), 'echo 0');
  stub(join(fake, 'curl'), `echo curl >> "${log}"; while [ "$1" != -o ]; do shift; done; echo "$3" > "$2"`);
  stub(join(fake, 'sha256sum'), 'cat >/dev/null; exit "${FAKE_BAD_SUM:-0}"');
  stub(join(fake, 'tar'), `case "$(cat "$2")" in *nodejs*) tools="node npm npx";; *) tools="java javac";; esac
while [ "$1" != -C ]; do shift; done; mkdir -p "$2/bin"
for t in $tools; do printf '#!/bin/sh\\necho %s "$@" >> "${log}"\\n' "$t" > "$2/bin/$t"; chmod +x "$2/bin/$t"; done`);
  stub(join(project, 'node_modules/.bin/firebase'), `echo firebase "$@" >> "${log}"`);

  const run = (extra = {}) => spawnSync('bash', [join(project, 'scripts/setup-cloud-env.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${fake}:/usr/bin:/bin`, HOME: join(dir, 'home'),
      TL_TOOLCHAIN_PREFIX: join(dir, 'opt'), TL_TOOLCHAIN_BIN: join(dir, 'bin'), TL_TOOLCHAIN_PROFILE: join(dir, 'profile.sh'),
      ...extra,
    },
  });

  const bad = run({ FAKE_BAD_SUM: '1' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Checksum mismatch/);
  assert.ok(!existsSync(join(dir, 'opt')));

  writeFileSync(log, '');
  for (let i = 0; i < 2; i += 1) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
  }
  const calls = readFileSync(log, 'utf8').split('\n');
  assert.equal(calls.filter((c) => c === 'curl').length, 2);
  assert.equal(calls.filter((c) => c.startsWith('npm ci')).length, 2);
  assert.ok(calls.includes('firebase setup:emulators:firestore'));
  assert.ok(existsSync(join(dir, 'bin/java')));

  const rc = readFileSync(join(dir, 'home/.bashrc'), 'utf8');
  assert.equal(rc.split('\n').filter(Boolean).length, 2);
  const fresh = spawnSync('bash', ['-c', `. "${join(dir, 'home/.profile')}"; command -v java; command -v node; echo "$JAVA_HOME"`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  const [java, node, home] = fresh.stdout.trim().split('\n');
  assert.match(java, /temurin-25.*\/bin\/java$/);
  assert.match(node, /node-v22.*\/bin\/node$/);
  assert.match(home, /temurin-25/);
});
