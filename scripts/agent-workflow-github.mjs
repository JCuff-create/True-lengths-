/**
 * GitHub backend for the workflow state machine.
 *
 * Ledger entries are annotated tag objects referenced by
 * `refs/<ledgerRefPrefix><seq>`. GitHub refuses to create a ref that already
 * exists, which makes each append atomic. These refs sit outside refs/heads,
 * so they are not branches and do not start CI. Only accounts with write
 * access can create them, so public issue comments cannot forge state.
 */
import { spawnSync } from 'node:child_process';

export function ghApi(method, path, body) {
  const args = ['api', '--method', method, path];
  if (body !== undefined) args.push('--input', '-');
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    input: body === undefined ? undefined : JSON.stringify(body),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || `gh api ${method} ${path} failed`).trim();
    const error = new Error(message);
    error.status = Number(/HTTP (\d{3})/.exec(message)?.[1]) || undefined;
    throw error;
  }
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}

export function createGitHubBackend(config, api = ghApi) {
  const repo = `repos/${config.repository}`;
  const prefix = config.ledgerRefPrefix;
  const refName = (seq) => `${prefix}${String(seq).padStart(10, '0')}`;
  let anchor;

  async function readEntry(ref) {
    if (ref.object?.type !== 'tag') throw new Error(`Unexpected ledger object at ${ref.ref}.`);
    const tag = await api('GET', `${repo}/git/tags/${ref.object.sha}`);
    const entry = JSON.parse(tag.message);
    if (!entry || typeof entry.tickets !== 'object' || entry.tickets === null) throw new Error(`Corrupt ledger entry at ${ref.ref}.`);
    return entry;
  }

  async function findRef(seq) {
    try {
      return await api('GET', `${repo}/git/ref/${refName(seq)}`);
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  return {
    async readLedger() {
      const refs = await api('GET', `${repo}/git/matching-refs/${prefix}`);
      let latest = null;
      let seq = 0;
      for (const ref of refs) {
        const match = /^(\d{10})$/.exec(ref.ref.slice(`refs/${prefix}`.length));
        if (match && Number(match[1]) > seq) {
          seq = Number(match[1]);
          latest = ref;
        }
      }
      return latest ? { seq, tickets: (await readEntry(latest)).tickets } : { seq: 0, tickets: {} };
    },

    async appendEntry(seq, entry) {
      anchor ??= (await api('GET', `${repo}/git/ref/heads/${config.baseBranch}`)).object.sha;
      const tag = await api('POST', `${repo}/git/tags`, {
        tag: `agent-workflow-${seq}`,
        message: JSON.stringify(entry),
        object: anchor,
        type: 'commit',
      });
      try {
        await api('POST', `${repo}/git/refs`, { ref: `refs/${refName(seq)}`, sha: tag.sha });
        return true;
      } catch (error) {
        // The write may have landed despite an error, or another writer won.
        const existing = await findRef(seq);
        if (!existing) throw error;
        return (await readEntry(existing)).nonce === entry.nonce;
      }
    },

    async getIssue(number) {
      const issue = await api('GET', `${repo}/issues/${number}`);
      return { state: issue.state, labels: issue.labels.map((label) => label.name), isPullRequest: Boolean(issue.pull_request) };
    },

    async getPullRequest(number) {
      const pull = await api('GET', `${repo}/pulls/${number}`);
      return {
        state: pull.state,
        isDraft: pull.draft === true,
        headSha: pull.head.sha,
        headRef: pull.head.ref,
        baseRef: pull.base.ref,
        sameRepo: pull.head.repo?.full_name === config.repository,
      };
    },

    async addLabels(number, labels) {
      await api('POST', `${repo}/issues/${number}/labels`, { labels });
    },

    async removeLabel(number, label) {
      try {
        await api('DELETE', `${repo}/issues/${number}/labels/${encodeURIComponent(label)}`);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    },

    async comment(number, body) {
      await api('POST', `${repo}/issues/${number}/comments`, { body });
    },

    async assignOwner(number, login) {
      await api('POST', `${repo}/issues/${number}/assignees`, { assignees: [login] });
    },
  };
}
