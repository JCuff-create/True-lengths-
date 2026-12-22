#!/usr/bin/env node
/**
 * Local secret scan for committed source. Does not contact cloud services.
 * Fails if private keys, live service-account JSON, or server API keys appear
 * outside ignored env files.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const skip = new Set(['node_modules', 'dist', 'coverage', '.git']);
const patterns = [
  { name: 'private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Google service account', re: /"type"\s*:\s*"service_account"/ },
  { name: 'Gemini/server API key assignment', re: /GEMINI_API_KEY\s*[:=]\s*['"][^'"]{8,}['"]/ },
  { name: 'OpenAI/server API key assignment', re: /OPENAI_API_KEY\s*[:=]\s*['"][^'"]{8,}['"]/ },
  { name: 'OpenAI secret-looking token', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/ },
  { name: 'AWS secret', re: /AKIA[0-9A-Z]{16}/ },
];

const hits = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (skip.has(entry) || entry.startsWith('.env')) continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      walk(path);
      continue;
    }
    if (!/\.(ts|tsx|js|mjs|json|md|rules|yml|yaml|env.example)$/.test(entry) && entry !== '.env.example') continue;
    const text = readFileSync(path, 'utf8');
    for (const pattern of patterns) {
      if (!pattern.re.test(text)) continue;
      if ((pattern.name === 'Gemini/server API key assignment' || pattern.name === 'OpenAI/server API key assignment')
        && /example-test-key|MY_GEMINI_API_KEY|MY_OPENAI_API_KEY|gemini-fixture-key/.test(text)
        && relative(root, path).startsWith('tests/')) {
        continue;
      }
      hits.push(`${relative(root, path)}: ${pattern.name}`);
    }
  }
}

walk(root);
if (hits.length) {
  console.error('Secret scan failed:');
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log('Secret scan passed: no private keys or server credentials found in tracked source patterns.');
