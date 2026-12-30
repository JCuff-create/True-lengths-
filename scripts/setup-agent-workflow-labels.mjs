#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const labels = [
  ['proposed', 'C5DEF5', 'Proposed backlog item; not approved for implementation'],
  ['approved', '0E8A16', 'Owner-approved backlog item'],
  ['agent:queued', '1D76DB', 'Assigned and waiting for a development agent'],
  ['agent:in-progress', 'FBCA04', 'Claimed by a development agent'],
  ['agent:qa', '5319E7', 'Waiting for independent QA'],
  ['agent:review', '0052CC', 'Waiting for independent code review'],
  ['agent:changes-requested', 'D93F0B', 'Returned for correction'],
  ['agent:blocked', 'B60205', 'Stopped after the retry cap or a blocker'],
  ['agent:needs-owner', 'E99695', 'Escalated to the owner after unresolved failure'],
  ['agent:ready-for-owner', '006B75', 'QA and review passed; waiting for owner merge approval'],
];

for (const [name, color, description] of labels) {
  const result = spawnSync(
    'gh',
    ['label', 'create', name, '--color', color, '--description', description, '--force'],
    { stdio: 'inherit' }
  );
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
