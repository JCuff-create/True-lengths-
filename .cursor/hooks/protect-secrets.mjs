#!/usr/bin/env node
import { stdin } from 'node:process';
import path from 'node:path';

const input = JSON.parse(await readStdin());
const filePath = String(input.file_path || '');
const base = path.basename(filePath);

const denied =
  (base.startsWith('.env') && base !== '.env.example') ||
  /credentials\.json$/i.test(base) ||
  /serviceAccount/i.test(base) ||
  filePath.includes(`${path.sep}.local-backups${path.sep}`);

if (denied) {
  process.stdout.write(JSON.stringify({
    permission: 'deny',
    user_message: 'Secret or backup files cannot be read by agents.',
  }));
  process.exit(0);
}

process.stdout.write(JSON.stringify({ permission: 'allow' }));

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
