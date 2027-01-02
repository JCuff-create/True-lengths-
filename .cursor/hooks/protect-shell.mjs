#!/usr/bin/env node
import { checkShell, readInput } from './policy.mjs';

const input = await readInput();
const reason = checkShell(String(input.command || ''), { cwd: input.cwd || process.cwd() });

process.stdout.write(JSON.stringify(reason
  ? { permission: 'deny', user_message: reason, agent_message: reason }
  : { permission: 'allow' }));
