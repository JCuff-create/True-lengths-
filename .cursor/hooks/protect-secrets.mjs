#!/usr/bin/env node
import { checkRead, readInput } from './policy.mjs';

const reason = checkRead(await readInput());

process.stdout.write(JSON.stringify(reason
  ? { permission: 'deny', user_message: reason }
  : { permission: 'allow' }));
