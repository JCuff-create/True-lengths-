#!/usr/bin/env node
import { main } from './agent-workflow.mjs';

const args = process.argv.slice(2);
if (args.length !== 2) {
  console.error('Usage: node scripts/claim-agent-ticket.mjs <issue> <run-id>');
  process.exitCode = 1;
} else {
  process.exitCode = await main(['claim', ...args]);
}
