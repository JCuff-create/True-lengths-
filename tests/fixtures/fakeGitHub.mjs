/** In-memory stand-in for the GitHub REST endpoints the workflow uses. */
export const REPO = 'JCuff-create/True-lengths-';
export const sha = (n) => n.toString(16).padStart(40, '0');

export function emptyState() {
  return { issues: {}, pulls: {}, refs: {}, tags: {}, comments: [], events: [], nextTag: 1 };
}

export function addIssue(state, number, labels = ['approved']) {
  state.issues[number] = { state: 'open', labels: [...labels], assignees: [] };
}

export function addPull(state, number, issue, headSha, extra = {}) {
  state.pulls[number] = { state: 'open', draft: true, headSha, headRef: `agent/issue-${issue}-work`, baseRef: 'main', repo: REPO, ...extra };
}

function fail(status, message) {
  const error = new Error(`gh: ${message} (HTTP ${status})`);
  error.status = status;
  throw error;
}

export function handle(state, method, path, body) {
  const route = path.replace(`repos/${REPO}/`, '');
  let m;
  if (route === 'git/ref/heads/main') return { ref: 'refs/heads/main', object: { type: 'commit', sha: sha(1) } };
  if ((m = /^git\/matching-refs\/(.*)$/.exec(route))) {
    return Object.entries(state.refs).filter(([ref]) => ref.startsWith(`refs/${m[1]}`)).map(([ref, object]) => ({ ref, object }));
  }
  if ((m = /^git\/ref\/(.*)$/.exec(route))) {
    const ref = `refs/${m[1]}`;
    return state.refs[ref] ? { ref, object: state.refs[ref] } : fail(404, 'Not Found');
  }
  if (route === 'git/tags' && method === 'POST') {
    const id = sha(1000 + state.nextTag++);
    state.tags[id] = { sha: id, message: body.message };
    return state.tags[id];
  }
  if ((m = /^git\/tags\/(.*)$/.exec(route))) return state.tags[m[1]] ?? fail(404, 'Not Found');
  if (route === 'git/refs' && method === 'POST') {
    if (state.refs[body.ref]) fail(422, 'Reference already exists');
    state.refs[body.ref] = { type: 'tag', sha: body.sha };
    return { ref: body.ref };
  }
  if ((m = /^pulls\/(\d+)$/.exec(route))) {
    const p = state.pulls[m[1]] ?? fail(404, 'Not Found');
    return { state: p.state, draft: p.draft, head: { sha: p.headSha, ref: p.headRef, repo: { full_name: p.repo } }, base: { ref: p.baseRef } };
  }
  if ((m = /^issues\/(\d+)(?:\/(.*))?$/.exec(route))) {
    const number = Number(m[1]);
    const rest = m[2];
    if (rest === 'comments' && method === 'POST') {
      state.comments.push({ number, body: body.body });
      return {};
    }
    if (state.pulls[number] && !rest) return { state: 'open', labels: [], pull_request: {} };
    const issue = state.issues[number] ?? fail(404, 'Not Found');
    if (!rest) return { state: issue.state, labels: issue.labels.map((name) => ({ name })) };
    if (rest === 'labels' && method === 'POST') {
      for (const label of body.labels) {
        if (!issue.labels.includes(label)) {
          issue.labels.push(label);
          state.events.push({ number, added: label, labels: [...issue.labels] });
        }
      }
      return [];
    }
    if (rest.startsWith('labels/') && method === 'DELETE') {
      const label = decodeURIComponent(rest.slice(7));
      if (!issue.labels.includes(label)) fail(404, 'Label does not exist');
      issue.labels = issue.labels.filter((l) => l !== label);
      return [];
    }
    if (rest === 'assignees') {
      issue.assignees.push(...body.assignees);
      return {};
    }
  }
  return fail(404, `Unhandled ${method} ${path}`);
}
