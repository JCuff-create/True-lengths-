#!/usr/bin/env node
import { stdin } from 'node:process';

const input = JSON.parse(await readStdin());
const command = String(input.command || '');

const deny = [
  { pattern: /\bgh\s+pr\s+merge\b/i, reason: 'Merging a pull request needs the owner\'s explicit approval.' },
  { pattern: /\bgit\s+merge\b/i, reason: 'Merging needs the owner\'s explicit approval.' },
  { pattern: /\bgit\s+push\b[^\n]*\b(main|master)\b/i, reason: 'Pushing to main is blocked.' },
  { pattern: /\bgit\s+push\b[^\n]*(-f|--force|--force-with-lease)\b/i, reason: 'Force-push is blocked.' },
  { pattern: /\bgh\s+api\b[^\n]*branch.?protection/i, reason: 'Branch protection changes are blocked.' },
  { pattern: /\b(firebase\s+deploy|gcloud\s+run\s+deploy|gcloud\s+app\s+deploy|gcloud\s+builds\s+submit)\b/i, reason: 'Deploying needs the owner\'s explicit approval.' },
  { pattern: /\bgcloud\s+firestore\b[^\n]*(import|export|delete|restore|indexes\s+composite\s+create)/i, reason: 'Production Firestore changes are blocked.' },
  { pattern: /\b(cat|less|more|head|tail|sed|awk|grep|rg)\b[^\n]*(\.env(\.|$|\s)|credentials\.json|serviceAccount)/i, reason: 'Reading secret files is blocked.' },
];

for (const rule of deny) {
  if (rule.pattern.test(command)) {
    respond('deny', rule.reason);
  }
}

respond('allow');

function respond(permission, reason) {
  const payload = { permission };
  if (reason) {
    payload.user_message = reason;
    payload.agent_message = reason;
  }
  process.stdout.write(JSON.stringify(payload));
  process.exit(0);
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => {
      data += chunk;
    });
    stdin.on('end', () => resolve(data || '{}'));
    stdin.on('error', reject);
  });
}
