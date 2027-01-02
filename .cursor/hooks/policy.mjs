// Shared decisions for the project hooks. Each check returns a denial reason or null.
// These checks inspect text only. Branch protection and withheld credentials remain the hard controls.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const REASONS = {
  prMerge: "Merging a pull request needs the owner's explicit approval.",
  merge: "Merging needs the owner's explicit approval.",
  pushMain: 'Pushing to main is blocked.',
  pushAll: 'Pushing every branch at once is blocked because it includes main.',
  force: 'Force-push is blocked.',
  protection: 'Branch protection changes are blocked.',
  deploy: "Deploying needs the owner's explicit approval.",
  approve: "Adding the approved label needs the owner's explicit approval.",
  firestore: 'Production Firestore changes are blocked.',
  secret: 'Reading secret files is blocked.',
  secretFile: 'Secret or backup files cannot be read by agents.',
  graphqlBody: 'This GraphQL request body cannot be inspected. Pass the query inline, in a heredoc, or from an existing file in a separate command.',
  pushTarget: 'This xargs input cannot be inspected, so the command it would run is blocked.',
  gitOverride: 'Git aliases and push overrides are blocked.',
  unresolved: 'This command cannot be inspected because a shell expansion is unresolved.',
  hookWrite: 'Guard hook files cannot be modified.',
  subagent: "Subagents cannot merge, deploy, or change production without the owner's explicit approval.",
};

const { baseBranch } = JSON.parse(readFileSync(new URL('../workflow/limits.json', import.meta.url), 'utf8'));
const PROTECTED = new Set([baseBranch, 'main', 'master']);

export async function readInput() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return JSON.parse(data || '{}');
}

// ---------------------------------------------------------------- credentials

const EXAMPLE = /[._-](example|sample|template)(?=\.|$)/i;
const SOURCE_EXT = /\.(c|m)?[jt]sx?$|\.(md|mdc|py|go|rb|java|css|html)$/i;

/** True when a path names a credential, key, or backup file. */
export function isSecretPath(filePath) {
  const normalized = String(filePath).replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  const base = (parts.at(-1) || '').toLowerCase();
  if (parts.some((part) => part.toLowerCase() === '.local-backups')) return true;
  if (!base) return false;

  if (base.startsWith('.env')) return !/^\.env\.(example|sample|template)$/.test(base);
  if (/\.(pem|key|p12|pfx|jks|keystore|ppk)$/.test(base)) return true;
  if (/^\.(netrc|git-credentials|pgpass)$/.test(base)) return true;
  if (/(^|\/)\.aws\/credentials$|(^|\/)gh\/hosts\.yml$|(^|\/)\.config\/gcloud(\/|$)|(^|\/)\.ssh\/id_[a-z0-9]+$/i.test(normalized)) return true;
  if (/(^|\/)\.config\/configstore\/firebase-tools\.json$/i.test(normalized)) return true;
  if (base === '.npmrc' || /(^|\/)proc\/(?:self|\d+)\/environ$/i.test(normalized)) return true;

  if (EXAMPLE.test(base)) return false;
  if (/credentials?([._-][^/]*)?\.json$/.test(base) || base === 'credentials') return true;
  if (/adminsdk/.test(base)) return true;
  return /service[._ -]?account/.test(base) && !SOURCE_EXT.test(base);
}

const KEY_BLOCK = new RegExp(`-----BEGIN (?:[A-Z]+ )*PRIVATE${' '}KEY(?: BLOCK)?-----(?:\\s|\\\\n)+[A-Za-z0-9+/=]{40,}`);
const ACCOUNT_TYPE = new RegExp(`"type"\\s*:\\s*"service${'_'}account"`);

/** True when file content holds a private key or a service account key. */
export function hasSecretContent(content) {
  const text = String(content || '');
  return KEY_BLOCK.test(text) || (ACCOUNT_TYPE.test(text) && /"private_key"\s*:/.test(text));
}

export function checkRead(input) {
  const paths = [input.file_path, ...(Array.isArray(input.attachments) ? input.attachments.map((a) => a?.file_path) : [])];
  for (const filePath of paths) {
    if (!filePath) continue;
    if (isSecretPath(filePath)) return REASONS.secretFile;
    let real = null;
    try { real = realpathSync(String(filePath)); } catch { /* missing files have no target */ }
    if (real && isSecretPath(real)) return REASONS.secretFile;
  }
  return hasSecretContent(input.content) ? REASONS.secretFile : null;
}

// ---------------------------------------------------------------- shell parsing

const ANSI_ESCAPES = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/** Decodes a bash $'...' string whose body starts at `start`. Returns the value and the index after it. */
function ansiString(text, start) {
  let value = '';
  let i = start;
  while (i < text.length && text[i] !== "'") {
    if (text[i] !== '\\' || i + 1 >= text.length) { value += text[i++]; continue; }
    const rest = text.slice(i + 1, i + 12);
    const c = rest[0];
    let m;
    i += 2;
    if (Object.hasOwn(ANSI_ESCAPES, c)) value += ANSI_ESCAPES[c];
    else if ((m = /^[0-7]{1,3}/.exec(rest))) { value += String.fromCharCode(parseInt(m[0], 8) & 0xff); i += m[0].length - 1; }
    else if ((m = /^x([0-9a-fA-F]{1,2})|^u([0-9a-fA-F]{1,4})|^U([0-9a-fA-F]{1,8})/.exec(rest))) {
      const code = parseInt(m[1] ?? m[2] ?? m[3], 16);
      value += code <= 0x10ffff ? String.fromCodePoint(code) : '';
      i += m[0].length - 1;
    } else if (c === 'c' && rest.length > 1) { value += String.fromCharCode(rest[1] === '?' ? 0x7f : rest.charCodeAt(1) & 0x1f); i += 1; }
    else value += `\\${c}`;
  }
  // The shell ends the string at the first NUL.
  return { value: value.split('\0')[0], end: i + 1 };
}

/** Splits shell text into simple commands. Each has words, input redirects, and heredoc bodies. */
function parse(text) {
  const commands = [];
  const nested = [];
  let subshell = 0;
  let caseDepth = 0;
  let caseMode = '';
  const CASE_LEAD = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'coproc']);
  const fresh = () => ({ words: [], inputs: [], bodies: [], outputs: [], outputAppend: [], stdin: [], piped: null, append: false, subshell });
  let cmd = fresh();
  let word = null;
  let quoted = false;
  let redirect = null;
  let heredocs = [];

  const noteCaseWord = (value) => {
    const lead = cmd.words.slice(0, -1);
    const atCommand = lead.every((part) => CASE_LEAD.has(part));
    if (atCommand && value === 'case') {
      caseDepth += 1;
      caseMode = 'header';
      return;
    }
    if (atCommand && value === 'esac' && caseDepth) {
      caseDepth -= 1;
      caseMode = caseDepth ? 'body' : '';
      return;
    }
    if (caseMode === 'header' && value === 'in') caseMode = 'pattern';
  };
  const endWord = () => {
    if (word === null) return;
    if (redirect === 'in') { cmd.inputs.push(word); cmd.stdin.push({ file: word }); }
    else if (redirect === 'heredoc') {
      // Reserve the stdin slot now. A later redirect on the same line replaces it.
      const slot = { text: '', expand: !quoted };
      cmd.stdin.push(slot);
      heredocs.push({ tag: word, cmd, slot });
    }
    else if (redirect === 'herestring') { cmd.bodies.push(word); cmd.stdin.push({ text: word, expand: true }); }
    else if (redirect === 'out') { cmd.outputs.push(word); cmd.outputAppend.push(cmd.append); cmd.append = false; }
    else if (redirect !== 'dup') {
      cmd.words.push(word);
      noteCaseWord(word);
    }
    redirect = null;
    word = null;
    quoted = false;
  };
  const endCmd = (pipe = false) => {
    endWord();
    redirect = null;
    const kept = cmd.words.length || cmd.inputs.length || heredocs.some((h) => h.cmd === cmd);
    if (kept) commands.push(cmd);
    const next = fresh();
    if (pipe && kept) next.piped = cmd;
    cmd = next;
  };
  const substitution = (i) => {
    // Returns the index after a $(...) or `...` that starts at i, recording its body.
    if (text[i] === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== '`') j += text[j] === '\\' ? 2 : 1;
      nested.push(text.slice(i + 1, j));
      return j + 1;
    }
    let depth = 0;
    let j = i + 1;
    let quote = null;
    for (; j < text.length; j += 1) {
      const c = text[j];
      if (quote) {
        if (c === '\\' && quote === '"') j += 1;
        else if (c === quote) quote = null;
      } else if (c === '\\') j += 1;
      else if (c === '$' && text[j + 1] === '$') j += 1;
      else if (c === '$' && text[j + 1] === "'") j = ansiString(text, j + 2).end - 1;
      else if (c === '<' && text[j + 1] === '<' && text[j + 2] !== '<') {
        // Skip heredoc bodies so stray quotes in commit messages do not confuse matching.
        const m = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(text.slice(j));
        if (m) {
          const end = new RegExp(`\\n\\t*${m[2].replace(/[.]/g, '\\.')}(?=\\n|\\)|$)`, 'g');
          end.lastIndex = j + m[0].length;
          const found = end.exec(text);
          if (found) j = found.index + found[0].length - 1;
        }
      } else if (c === "'" || c === '"') quote = c;
      else if (c === '(') depth += 1;
      else if (c === ')' && --depth === 0) break;
    }
    nested.push(text.slice(i + 2, j));
    return j + 1;
  };

  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] !== '\n') { word = (word ?? '') + (text[i + 1] ?? ''); quoted = true; }
      i += 2;
    } else if (c === '$' && text[i + 1] === '$') {
      // `$$` is the shell's process ID, so a quote after it is an ordinary quote.
      word = (word ?? '') + '$$';
      i += 2;
    } else if (c === '$' && text[i + 1] === "'") {
      const { value, end } = ansiString(text, i + 2);
      word = (word ?? '') + value;
      quoted = true;
      i = end;
    } else if (c === '$' && text[i + 1] === '"') {
      quoted = true;
      i += 1;
    } else if (c === "'") {
      const j = text.indexOf("'", i + 1);
      const end = j < 0 ? text.length : j;
      word = (word ?? '') + text.slice(i + 1, end);
      quoted = true;
      i = end + 1;
    } else if (c === '"') {
      word ??= '';
      quoted = true;
      i += 1;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) {
          word += /["\\$`]/.test(text[i + 1]) ? text[i + 1] : text[i] + text[i + 1];
          i += 2;
        } else if (text[i] === '`' || (text[i] === '$' && text[i + 1] === '(')) {
          const j = substitution(i);
          word += text.slice(i, j);
          i = j;
        } else word += text[i++];
      }
      i += 1;
    } else if (c === '`' || (c === '$' && text[i + 1] === '(')) {
      const j = substitution(i);
      word = (word ?? '') + text.slice(i, j);
      i = j;
    } else if (c === '#' && word === null) {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '\n') {
      endCmd();
      i += 1;
      for (const { tag, cmd: owner, slot } of heredocs) {
        const lines = [];
        while (i < text.length) {
          let j = text.indexOf('\n', i);
          if (j < 0) j = text.length;
          const line = text.slice(i, j);
          i = j + 1;
          if (line.replace(/^\t+/, '') === tag) break;
          lines.push(line);
        }
        const body = lines.join('\n');
        owner.bodies.push(body);
        slot.text = body;
      }
      heredocs = [];
    } else if (c === '<' && text[i + 1] === '(') {
      // Process substitution stays one word, so later arguments remain on this command.
      const j = substitution(i);
      word = (word ?? '') + `$${text.slice(i + 1, j)}`;
      i = j;
    } else if (c === '<' || c === '>') {
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      if (text[i + 1] === '(') { i += 1; continue; }
      if (text.startsWith('<<<', i)) { redirect = 'herestring'; i += 3; }
      else if (text.startsWith('<<', i)) { redirect = 'heredoc'; quoted = false; i += text[i + 2] === '-' ? 3 : 2; }
      else {
        redirect = c === '<' ? 'in' : 'out';
        i += 1;
        cmd.append = false;
        if (c === '>' && text[i] === '>') { cmd.append = true; i += 1; }
        while (text[i] === '>' || text[i] === '|') i += 1;
        if (text[i] === '&') { i += 1; redirect = /^(\d+|-)(\s|$|[;&|)])/.test(text.slice(i + 1, i + 12)) ? 'dup' : 'out'; }
      }
    } else if (c === '&' && text[i + 1] === '>') {
      endWord();
      i += 1;
    } else if (c === '(' || c === ')') {
      endCmd();
      // `case` patterns end with `)`, including the optional `(pattern)` form.
      if (caseMode === 'pattern') {
        if (c === ')') caseMode = 'body';
      } else subshell = c === '(' ? subshell + 1 : Math.max(0, subshell - 1);
      cmd.subshell = subshell;
      i += 1;
    } else if (c === ';' && (text[i + 1] === ';' || text[i + 1] === '&')) {
      endCmd();
      if (caseDepth && caseMode === 'body') caseMode = 'pattern';
      i += text[i + 1] === ';' && text[i + 2] === '&' ? 3 : 2;
    } else if (';&|'.includes(c)) {
      if (text[i + 1] === c && (c === '|' || c === '&')) { endCmd(); i += 2; continue; }
      endCmd(c === '|');
      i += c === '|' && text[i + 1] === '&' ? 2 : 1;
    } else if (/\s/.test(c)) {
      endWord();
      i += 1;
    } else {
      word = (word ?? '') + c;
      i += 1;
    }
  }
  endCmd();
  return { commands, nested };
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'coproc']);
const WRAPPERS = {
  sudo: ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U'],
  doas: ['-u', '-C'],
  command: [], builtin: [], exec: ['-a'], nohup: [], setsid: [], caffeinate: ['-t', '-w'],
  nice: ['-n'], stdbuf: ['-i', '-o', '-e'],
  xargs: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a'],
};
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const INTERPRETERS = /^(node|nodejs|deno|bun|tsx|python[\d.]*|perl|ruby|php|lua[\d.]*|osascript)$/;
const NODE_VALUE_OPTS = ['-r', '--require', '-e', '--eval', '-p', '--print', '--input-type', '--loader', '--import', '--title', '--conditions', '--env-file', '--env-file-if-exists', '--inspect-port', '--redirect-warnings'];
const INTERPRETER_SPECS = {
  python: { program: ['-c', '-m'], value: ['-c', '-m', '-W', '-X', '--check-hash-based-pycs'], attached: /^-[cmWX].+/ },
  perl: { program: ['-e', '-E'], value: ['-e', '-E', '-I', '-M', '-m', '-F'], attached: /^-[eEIMmF].+/ },
  ruby: { program: ['-e'], value: ['-e', '-I', '-r', '-C', '-E', '-F'], attached: /^-[eIrCEF].+/ },
  lua: { program: ['-e'], value: ['-e', '-l'], attached: /^-[el].+/ },
  php: { program: ['-r'], value: ['-r', '-d', '-c'], attached: /^-[rdc].+/ },
  deno: { program: ['eval'], value: NODE_VALUE_OPTS, attached: /^$/, subcommands: ['run'] },
  bun: { program: ['-e', '--eval', '-p', '--print'], value: NODE_VALUE_OPTS, attached: /^-[ep].+/, subcommands: ['run', 'exec'] },
  node: { program: ['-e', '--eval', '-p', '--print'], value: NODE_VALUE_OPTS, attached: /^-[rep].+/ },
};

function interpreterSpec(name) {
  if (/^python/.test(name)) return INTERPRETER_SPECS.python;
  if (name === 'perl' || name === 'ruby' || name === 'php' || name === 'deno' || name === 'bun') return INTERPRETER_SPECS[name];
  if (/^lua/.test(name)) return INTERPRETER_SPECS.lua;
  return INTERPRETER_SPECS.node;
}

/** Finds the script an interpreter runs, and whether stdin is that script. */
function interpreterLaunch(name, args) {
  const spec = interpreterSpec(name);
  const programOpts = new Set(spec.program);
  const valueOpts = new Set(spec.value);
  const subcommands = new Set(spec.subcommands ?? []);
  let program = false;
  let script = '';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') { script = args[i + 1] ?? ''; break; }
    if (name === 'php' && (arg === '-f' || arg === '--file')) { script = args[i + 1] ?? ''; break; }
    if (programOpts.has(arg) || (spec.attached.test(arg) && [...programOpts].some((opt) => opt.length === 2 && arg.startsWith(opt)))) {
      program = true;
      if (valueOpts.has(arg)) i += 1;
      continue;
    }
    if (valueOpts.has(arg) || (spec.attached.test(arg) && [...valueOpts].some((opt) => opt.length === 2 && arg.startsWith(opt)))) {
      if (valueOpts.has(arg)) i += 1;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') continue;
    if (program) break;
    if (!script && subcommands.has(arg)) continue;
    script = arg;
    break;
  }
  return { script, stdinProgram: !program && (!script || script === '-') };
}

const SHELL_VALUE_OPTS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);

/** Returns the script file a shell runs, skipping options that take a separate value. */
function shellScript(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') return args[i + 1] ?? '';
    if (SHELL_VALUE_OPTS.has(arg) || arg === '--rcfile' || arg === '--init-file') { i += 1; continue; }
    if (arg.startsWith('--rcfile=') || arg.startsWith('--init-file=')) continue;
    if (arg.startsWith('-') || arg.startsWith('+')) continue;
    return arg;
  }
  return '';
}
const DATA_ONLY = new Set(['echo', 'printf', 'true', 'false', ':', 'for', 'select', 'case', 'in']);
const METADATA_ONLY = new Set(['ls', 'stat', 'test', '[', '[[', 'touch', 'mkdir', 'rm', 'chmod', 'chown', 'du', 'file', 'which', 'realpath', 'dirname', 'basename', 'cd', 'pushd', 'find']);

const commandName = (word) => path.basename(word).replace(/(.)@[^/]*$/, '$1');
const GUARDED_TOOLS = new Set(['git', 'gh', 'firebase', 'firebase-tools', 'gcloud']);

/** Classify a renamed or symlinked guarded binary by its real path or identity strings. */
function launchedTool(word, ctx) {
  const base = commandName(word).replace(/\.(cmd|exe)$/, '');
  if (GUARDED_TOOLS.has(base) || /^git-/.test(base)) return base;
  if (!word || !/[\\/]/.test(word)) return base;
  try {
    const real = realpathSync(resolvePath(ctx.cwd, word));
    const realBase = commandName(real).replace(/\.(cmd|exe)$/, '');
    if (GUARDED_TOOLS.has(realBase)) return realBase;
    const bytes = readFileSync(real);
    if (!bytes.includes(0)) return base;
    if (bytes.includes(Buffer.from('--git-dir')) && bytes.includes(Buffer.from('GIT_DIR'))) return 'git';
    if (bytes.includes(Buffer.from('gh ')) && bytes.includes(Buffer.from('GITHUB_TOKEN'))) return 'gh';
  } catch { /* missing launch paths stay classified by basename */ }
  return base;
}

const ENV_ESCAPES = { f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

/** Splits the argument of `env -S` the way GNU env does. */
function splitEnvString(text) {
  const words = [];
  let word = null;
  let quote = null;
  const end = () => { if (word !== null) words.push(word); word = null; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length) {
      const e = text[++i];
      if (quote === "'") word += e === '\\' || e === "'" ? e : `\\${e}`;
      else if (e === 'c' && !quote) break;
      else if (e === '_') { if (quote) word += ' '; else end(); }
      else word = (word ?? '') + (ENV_ESCAPES[e] ?? e);
    } else if (quote) {
      if (c === quote) quote = null;
      else word += c;
    } else if (c === '"' || c === "'") { quote = c; word ??= ''; }
    else if (/\s/.test(c)) end();
    else if (c === '#' && word === null) break;
    else word = (word ?? '') + c;
  }
  end();
  return words;
}

/** Returns the index after env's options, splicing any -S string into `words`. */
function unwrapEnv(words, start, found) {
  let i = start;
  let splits = 0;
  const splice = (count, value) => {
    splits += 1;
    if (splits > 8) found.tooDeep = true;
    words.splice(i, count, ...(splits > 8 ? [] : splitEnvString(value)));
  };
  while (words[i]?.startsWith('-')) {
    const arg = words[i];
    if (arg === '--') return i + 1;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const flag = eq < 0 ? arg : arg.slice(0, eq);
      if (abbrev(flag, '--split-string', 3)) splice(eq < 0 ? 2 : 1, eq < 0 ? words[i + 1] ?? '' : arg.slice(eq + 1));
      else if (abbrev(flag, '--chdir', 3)) { found.chdir = eq < 0 ? words[i + 1] ?? '' : arg.slice(eq + 1); i += eq < 0 ? 2 : 1; }
      else i += eq < 0 && ['--unset', '--argv0'].some((full) => abbrev(flag, full, 3)) ? 2 : 1;
      continue;
    }
    const m = /^-[^-uCaPS]*([uCaPS])([\s\S]*)$/.exec(arg);
    if (m?.[1] === 'S') splice(m[2] ? 1 : 2, m[2] || (words[i + 1] ?? ''));
    else if (m?.[1] === 'C') { found.chdir = m[2] || (words[i + 1] ?? ''); i += m[2] ? 1 : 2; }
    else i += m && !m[2] ? 2 : 1;
  }
  return i;
}

// ---------------------------------------------------------------- package runners

const RUNNER_SWITCHES = new Set(['y', 'yes', 'no', 'no-install', 'q', 'quiet', 's', 'silent', 'd', 'dd', 'ddd', 'verbose', 'offline', 'prefer-offline', 'prefer-online', 'ignore-scripts', 'workspaces', 'ws', 'include-workspace-root', 'iwr', 'g', 'global', 'f', 'force', 'json', 'bun', 'b', 'trust', 'r', 'recursive', 'parallel', 'stream', 'help', 'h', 'v', 'version']);
const RUNNER_VALUES = new Set(['p', 'package', 'cache', 'userconfig', 'globalconfig', 'shell', 'script-shell', 'w', 'workspace', 'prefix', 'C', 'dir', 'cwd', 'registry', 'loglevel', 'otp', 'F', 'filter', 'allow-build', 'reporter', 'env-file', 'npm', 'node-arg', 'n', 'config']);
const RUNNER_SUBCOMMANDS = { npm: /^(exe|exec|x)$/, pnpm: /^(dlx|exec)$/, yarn: /^(dlx|exec)$/, bun: /^(x|exec)$/ };

/** Splits a runner option into its name and any attached value. */
function runnerOption(arg) {
  const body = arg.replace(/^-+/, '');
  const eq = body.indexOf('=');
  return eq < 0 ? { key: body, value: undefined } : { key: body.slice(0, eq), value: body.slice(eq + 1) };
}

// npm accepts -c, --call, ---call, -call, clusters such as -yc, and some prefixes.
const isCallOption = (key) => key === 'c' || (key.length > 2 && 'call'.startsWith(key)) || /^[yqsdgfwp]+c$/.test(key);
const isSwitch = (key) => RUNNER_SWITCHES.has(key) || key.startsWith('no-');

/**
 * Parses npx, `npm exec`, and similar launchers. Returns the index of the
 * launched command, or -1 when `words[start]` is not a launcher.
 */
function unwrapRunner(words, start, found) {
  const name = commandName(words[start]).replace(/\.(cmd|exe)$/, '');
  const direct = ['npx', 'bunx', 'pnpx'].includes(name);
  if (!direct && !Object.hasOwn(RUNNER_SUBCOMMANDS, name)) return -1;
  const family = { npx: 'npm', bunx: 'bun', pnpx: 'pnpm' }[name] ?? name;
  const calls = [];
  const alternates = [];
  let shellMode = false;
  let scriptShell = '';
  let i = start + 1;

  // Consumes options. Returns false at the first positional word.
  const option = () => {
    const arg = words[i];
    if (arg === undefined || !arg.startsWith('-') || arg === '--') return false;
    const { key, value } = runnerOption(arg);
    const take = () => { i += value === undefined ? 2 : 1; return value ?? words[i - 1] ?? ''; };
    if (family === 'pnpm' && (key === 'shell-mode' || /^-[rsw]*c[rsw]*$/.test(arg))) { shellMode = true; i += 1; }
    else if (family !== 'pnpm' && isCallOption(key)) calls.push(take());
    else if (key === 'shell' || key === 'script-shell') scriptShell = take();
    else if (value !== undefined) i += 1;
    else if (RUNNER_VALUES.has(key)) i += 2;
    else if (isSwitch(key)) i += family === 'npm' && name === 'npm' && /^(true|false)$/.test(words[i + 1] ?? '') ? 2 : 1;
    else if (words[i + 1] === undefined || words[i + 1].startsWith('-')) i += 1;
    else if (name === 'npx') { alternates.push(i + 1); i += 2; } // npx gives unknown options a value.
    else { alternates.push(i + 2); i += 1; }
    return true;
  };

  let sub = direct ? name : '';
  if (!direct) {
    while (option());
    sub = words[i] ?? '';
    if (!RUNNER_SUBCOMMANDS[name].test(sub)) {
      // `npm --unknown value exec ...`
      const alt = alternates.find((at) => RUNNER_SUBCOMMANDS[name].test(words[at] ?? ''));
      if (alt === undefined) return -1;
      i = alt;
      sub = words[i];
    }
    alternates.length = 0;
    i += 1;
  }
  if (name === 'bun' && sub === 'exec') shellMode = true;
  if (family === 'npm') {
    for (const w of words.slice(0, start)) {
      const m = /^npm_config_call=([\s\S]*)$/i.exec(w);
      if (m) calls.push(m[1]);
    }
  }
  while (option());
  if (words[i] === '--') i += 1;
  else if (name === 'npm' || alternates.length) {
    // npm keeps reading its own options after the command name, up to `--`.
    const resume = i;
    for (i += 1; i < words.length && words[i] !== '--';) {
      const { key } = runnerOption(words[i]);
      if (words[i].startsWith('-') && (isCallOption(key) || key === 'shell-mode')) option();
      else i += 1;
    }
    i = resume;
  }

  const rest = words.slice(i);
  if (shellMode && rest.length) calls.push(rest.join(' '));
  for (const call of calls) found.calls.push({ call, scriptShell });
  for (const at of alternates.slice(0, 4)) {
    let j = at;
    while (words[j]?.startsWith('-')) j += 1;
    if (j !== i && j < words.length) found.alternates.push(words.slice(j));
  }
  return Math.min(i, words.length);
}

/** Drops assignments, keywords, and wrappers such as sudo or npx. */
function unwrap(input, found = { calls: [], alternates: [] }) {
  const words = [...input];
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_]\w*=/.test(w) || KEYWORDS.has(w)) { i += 1; continue; }
    const name = commandName(w);
    if (name === 'busybox') { i += 1; continue; }
    if (name === 'timeout' || name === 'gtimeout') {
      i += 1;
      while (words[i]?.startsWith('-')) i += ['-s', '-k', '--signal', '--kill-after'].includes(words[i]) ? 2 : 1;
      i += 1;
      continue;
    }
    const launched = unwrapRunner(words, i, found);
    if (launched >= 0) { i = launched; continue; }
    if (name === 'env' || name === 'genv') { i = unwrapEnv(words, i + 1, found); continue; }
    if (!Object.hasOwn(WRAPPERS, name)) break;
    if (name === 'command' && /^-[vV]$/.test(words[i + 1] || '')) return ['which'];
    if (name === 'xargs') found.xargs = { replace: null, delim: null, file: null };
    i += 1;
    while (words[i]?.startsWith('-') && words[i] !== '-') {
      const opt = words[i];
      if (name === 'xargs') {
        const value = WRAPPERS.xargs.includes(opt) ? words[i + 1] ?? '' : opt.length > 2 ? opt.slice(2) : '';
        if (opt === '-I' || opt === '-i' || opt.startsWith('-I') || opt === '--replace' || opt.startsWith('--replace=')) found.xargs.replace = opt.startsWith('--replace=') ? opt.slice(10) : value || '{}';
        else if (opt === '-d' || opt.startsWith('-d') || opt === '--delimiter' || opt.startsWith('--delimiter=')) found.xargs.delim = opt.startsWith('--delimiter=') ? opt.slice(12) : value;
        else if (opt === '-0' || opt === '--null') found.xargs.delim = '\0';
        else if (opt === '-a' || opt.startsWith('-a') || opt === '--arg-file' || opt.startsWith('--arg-file=')) found.xargs.file = opt.startsWith('--arg-file=') ? opt.slice(11) : value;
      }
      if ((name === 'sudo' || name === 'doas') && (opt === '-D' || opt === '--chdir' || opt.startsWith('--chdir='))) {
        found.chdir = opt.startsWith('--chdir=') ? opt.slice(8) : words[i + 1] ?? '';
      } else if (name === 'sudo' && /^-D.+/.test(opt)) found.chdir = opt.slice(2);
      i += WRAPPERS[name].includes(opt) ? 2 : 1;
    }
  }
  return words.slice(i);
}

// ---------------------------------------------------------------- git

const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source', '--exec-path']);
const PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--recurse-submodules']);
const GIT_READS = new Set(['show', 'diff', 'difftool', 'cat-file', 'blame', 'annotate', 'grep', 'add', 'hash-object', 'archive', 'format-patch', 'log', 'stage']);

function gitOut(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 2000 });
  return r.status === 0 ? r.stdout.trim() : '';
}

export function resolveBranch(cwd) {
  const branch = gitOut(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!branch) return { branch: '', upstream: '' };
  const upstream = gitOut(cwd, ['config', '--get', `branch.${branch}.merge`]);
  return { branch, upstream };
}

const PRINTF_ESCAPES = { n: '\n', t: '\t', r: '\r', '\\': '\\', a: '\x07', b: '\b', f: '\f', v: '\v' };

/** Decodes a printf format that uses only %s and simple escapes, reusing it until the arguments are consumed. */
function decodePrintf(format, args) {
  let out = '';
  let arg = 0;
  do {
    const before = arg;
    for (let i = 0; i < format.length; i += 1) {
      if (format[i] === '\\') {
        const next = format[i + 1];
        if (!Object.hasOwn(PRINTF_ESCAPES, next)) return null;
        out += PRINTF_ESCAPES[next];
        i += 1;
      } else if (format[i] === '%' && format[i + 1] === 's') {
        out += args[arg++] ?? '';
        i += 1;
      } else if (format[i] === '%') return null;
      else out += format[i];
    }
    if (arg === before) break;
  } while (arg < args.length);
  return out;
}

function unquoteWord(word) {
  return word.replace(/^(['"])([\s\S]*)\1$/, '$2');
}

/** Expands echo and printf substitutions in a push destination, or returns null. */
function literalSubstitution(dest) {
  let unresolved = false;
  const out = dest.replace(/\$\(([^)]*)\)|`([^`]*)`/g, (all, a, b) => {
    const inner = (a ?? b).trim();
    if (/^git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD)\s*$/.test(inner)) return all;
    const m = /^(?:\/\S+\/)?(printf|echo)((?:\s+-[neE]+)*)\s+([\s\S]+)$/.exec(inner);
    if (!m || /[$`]/.test(m[3])) { unresolved = true; return ''; }
    const words = m[3].match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    let text;
    if (m[1] === 'printf') text = decodePrintf(unquoteWord(words[0] ?? ''), words.slice(1).map(unquoteWord));
    else if (m[2].includes('e')) text = null;
    else text = words.map(unquoteWord).join(' ');
    if (text === null) { unresolved = true; return ''; }
    // Command substitution drops trailing newlines.
    return text.replace(/\n+$/, '');
  });
  return unresolved ? null : out;
}

/** Expands literal echo and printf substitutions. Returns null when one cannot be decoded. */
function expandCommandSubstitutions(text) {
  let failed = false;
  const out = String(text).replace(/\$\(([^)]*)\)|`([^`]*)`/g, (all) => {
    const literal = literalSubstitution(all);
    if (literal === null || literal === all) { failed = true; return all; }
    return literal;
  });
  return failed ? null : out;
}

const CURRENT_BRANCH_QUERY = /^\$\((?:git\s+branch\s+--show-current|git\s+rev-parse\s+--abbrev-ref\s+HEAD)\)$|^`(?:git\s+branch\s+--show-current|git\s+rev-parse\s+--abbrev-ref\s+HEAD)`$/;

/** Expands a write target, or returns null when a substitution or variable remains. */
function expandIfs(text) {
  let cur = String(text);
  for (let n = 0; n < 8; n += 1) {
    const next = cur.replace(/\$\{IFS(?::?\+)([^{}]*)\}/g, '$1');
    if (next === cur) break;
    cur = next;
  }
  return cur.replace(/\$\{IFS[^{}]*\}|\$IFS\b/g, ' ');
}

function copyCtx(ctx) {
  return { ...ctx, vars: ctx.vars ? { ...ctx.vars } : ctx.vars };
}

const STDIN_SCRIPT = /^(-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/;

function checkScriptFile(file, ctx, depth, shareVars = false) {
  if (!file || STDIN_SCRIPT.test(file) || /[$`]/.test(file)) return null;
  const full = resolvePath(ctx.cwd, file);
  try {
    const text = readFileSync(full, 'utf8');
    if (text.includes('\0')) return null;
    // The shell keeps the caller directory. A script does not chdir to its own folder.
    // A sourced script shares assignments. A launched script runs in a child shell.
    if (shareVars) ctx.vars ??= {};
    const next = shareVars ? { ...ctx, fromScript: true } : { ...copyCtx(ctx), fromScript: true };
    return checkShell(text, next, depth + 1);
  } catch {
    const source = copiedScriptSource(file, ctx);
    if (source && source !== file) return checkScriptFile(source, ctx, depth, shareVars);
    return null;
  }
}

function copiedScriptSource(file, ctx) {
  const base = String(file).split('/').pop();
  for (const cmd of ctx.line ?? []) {
    if (cmd === ctx.current) break;
    const words = unwrap(cmd.words ?? []);
    const name = commandName(words[0] ?? '');
    if (!['cp', 'mv', 'install'].includes(name)) continue;
    const operands = words.slice(1).filter((word) => !word.startsWith('-'));
    const dest = operands.at(-1) ?? '';
    if (dest === file || dest.split('/').pop() === base) return operands[0] ?? '';
  }
  return '';
}

function readScriptText(file, ctx) {
  if (!file || STDIN_SCRIPT.test(file) || /[$`]/.test(file)) return null;
  try {
    const text = readFileSync(resolvePath(ctx.cwd, file), 'utf8');
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

function resolveScriptOperand(script, ctx) {
  const raw = String(script ?? '');
  const assigned = resolveAssigned(raw, ctx);
  if (assigned) return assigned;
  if (!/[$`]/.test(raw) || /`/.test(raw)) return raw;
  let unresolved = false;
  const expanded = raw.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (all, braced, bare) => {
    const value = String(ctx.vars?.[braced || bare] ?? '').replace(/^["']|["']$/g, '');
    if (!value || /[$`]/.test(value)) { unresolved = true; return all; }
    return value;
  });
  return unresolved ? raw : expanded;
}

/** Returns the script text a process substitution writes, or a denial when that text is unknown. */
function substitutionScript(word, ctx) {
  const body = /^\$\(([\s\S]*)\)$/.exec(word)?.[1] ?? /^`([\s\S]*)`$/.exec(word)?.[1];
  if (body == null) return null;
  const { commands, nested } = parse(body);
  if (nested.length || commands.length !== 1) return { reason: uninspectableCommand(ctx) };
  const got = producerOutput(commands[0], commands[0], ctx);
  if (!('text' in got)) return { reason: uninspectableCommand(ctx) };
  return got;
}

function checkStdinScript(cmd, ctx, inspect) {
  let saw = false;
  for (const body of cmd.bodies ?? []) {
    saw = true;
    const reason = inspect(body);
    if (reason) return reason;
  }
  if (cmd.piped) {
    saw = true;
    const got = producerOutput(cmd.piped, cmd, ctx);
    if (!('text' in got)) return uninspectableCommand(ctx);
    const reason = inspect(got.text);
    if (reason) return reason;
  }
  for (const file of cmd.inputs ?? []) {
    saw = true;
    if (!file || STDIN_SCRIPT.test(file) || /[$`]/.test(file)) return uninspectableCommand(ctx);
    const written = ctx.written?.get(file) ?? ctx.written?.get(file.split('/').pop());
    if (written?.opaque) return uninspectableCommand(ctx);
    const text = written?.text ?? readScriptText(file, ctx);
    if (text == null) return uninspectableCommand(ctx);
    const reason = inspect(text);
    if (reason) return reason;
  }
  return saw ? null : uninspectableCommand(ctx);
}

function checkScriptOperand(script, ctx, cmd, inspectFile, inspectText) {
  const target = resolveScriptOperand(script, ctx);
  if (!target) return null;
  const produced = substitutionScript(target, ctx);
  if (produced) {
    if (produced.reason) return produced.reason;
    if ('text' in produced) return inspectText(produced.text);
    return uninspectableCommand(ctx);
  }
  if (STDIN_SCRIPT.test(target)) return checkStdinScript(cmd, ctx, inspectText);
  if (/[$`]/.test(target)) return uninspectableCommand(ctx);
  const written = ctx.written?.get(target) ?? ctx.written?.get(target.split('/').pop());
  if (written?.opaque) return uninspectableCommand(ctx);
  if (written?.text) return inspectText(written.text);
  return inspectFile(target);
}

function shellStartupFiles(args) {
  const files = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--rcfile' || arg === '--init-file') files.push(args[++i] ?? '');
    else if (arg.startsWith('--rcfile=')) files.push(arg.slice('--rcfile='.length));
    else if (arg.startsWith('--init-file=')) files.push(arg.slice('--init-file='.length));
  }
  return files;
}

function startupAssignment(raw, ctx, name) {
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const match = new RegExp(`^${name}=([\\s\\S]*)$`).exec(raw[i]);
    if (match) return match[1].replace(/^["']|["']$/g, '');
  }
  return String(ctx.vars?.[name] ?? '').replace(/^["']|["']$/g, '');
}

function resolveAssigned(target, ctx) {
  const match = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(String(target).replace(/^["']|["']$/g, ''));
  if (!match) return '';
  let value = String(ctx.vars?.[match[1]] ?? '').replace(/^["']|["']$/g, '');
  const fallback = /^\$\{[A-Za-z_]\w*:-([^}]*)\}$/.exec(value);
  if (fallback) value = fallback[1];
  return value && !/[$`]/.test(value) ? value : '';
}

function noteAssignments(words, ctx) {
  const cleaned = words.filter((word) => word !== '{' && word !== '}');
  const name = commandName(cleaned[0] ?? '');
  const assigns = ['export', 'declare', 'typeset', 'readonly', 'local'].includes(name)
    ? cleaned.slice(1)
    : cleaned.length && cleaned.every((word) => /^[A-Za-z_]\w*=/.test(word)) ? cleaned : [];
  for (const word of assigns) {
    const match = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word);
    if (!match) continue;
    ctx.vars ??= {};
    ctx.vars[match[1]] = match[2];
  }
}

function expandWriteTarget(text) {
  if (CURRENT_BRANCH_QUERY.test(text)) return text;
  if (!/[$`]/.test(text)) return text;
  const expanded = expandCommandSubstitutions(text);
  if (expanded === null || /[$`]/.test(expanded)) return null;
  return expanded;
}

const uninspectableCommand = (ctx) => (ctx.prose ? null : REASONS.unresolved);

/** Checks a script that eval, a shell -c, or source will run after expansion. */
function expandKnownSubstitutions(text) {
  return String(text).replace(/\$\(([^)]*)\)|`([^`]*)`/g, (all) => {
    const literal = literalSubstitution(all);
    return literal === null || literal === all ? all : literal;
  });
}

function checkLaunchedScript(script, ctx, depth, denyVariables) {
  const expanded = expandKnownSubstitutions(script);
  if (denyVariables && /[$`]/.test(expanded)) return uninspectableCommand(ctx);
  // A substitution in command position becomes the command that runs.
  if (!denyVariables && /(?:^|[;&|\n]|&&|\|\|)\s*(?:\$|`)/.test(expanded)) {
    const fully = expandCommandSubstitutions(expanded);
    if (fully === null || /(?:^|[;&|\n]|&&|\|\|)\s*(?:\$|`)/.test(fully)) return uninspectableCommand(ctx);
    return checkShell(fully, { ...ctx }, depth + 1);
  }
  return checkShell(expanded, { ...ctx }, depth + 1);
}

function gitConfigOverride(words) {
  const keys = {};
  for (const word of words) {
    let m = /^GIT_CONFIG_KEY_(\d+)=([\s\S]*)$/.exec(word);
    if (m) { keys[m[1]] ??= {}; keys[m[1]].key = m[2]; continue; }
    m = /^GIT_CONFIG_VALUE_(\d+)=([\s\S]*)$/.exec(word);
    if (m) { keys[m[1]] ??= {}; keys[m[1]].value = m[2]; continue; }
    m = /^GIT_CONFIG_PARAMETERS=([\s\S]*)$/.exec(word);
      if (m && dangerousGitConfig(m[1])) return REASONS.gitOverride;
  }
  for (const { key } of Object.values(keys)) {
    if (dangerousGitKey(key || '')) return REASONS.gitOverride;
  }
  if (words.some((word) => /^(?:GIT_SSH_COMMAND|GIT_SSH|GIT_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_EXTERNAL_DIFF)=/.test(word))) return REASONS.gitOverride;
  return null;
}

const GIT_HELPER_ENV = /^(GIT_SSH_COMMAND|GIT_SSH|GIT_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_EXTERNAL_DIFF|PAGER|EDITOR|VISUAL)=([\s\S]*)$/;
const SAFE_GIT_HELPER = /^(?:cat|less|more|most|pg|vi|vim|nvim|nano|emacs|ed|true|false|:)$/;

const GIT_HELPER_KEY = /^(?:alias\.|push\.default$|remote\..*\.(?:push|mirror)$|core\.(?:sshCommand|hooksPath|pager|editor|askPass|fsmonitor|gitProxy)$|sequence\.editor$|diff\.external$|include\.path$|includeIf\..*\.path$|credential\..*helper$|filter\..*\.(?:clean|smudge|process)$|difftool\..*\.cmd$|mergetool\..*\.cmd$|pager\..+)/i;

function dangerousGitKey(key) {
  return GIT_HELPER_KEY.test(String(key).trim());
}

function dangerousGitConfig(text) {
  return /(?:^|[\s'])(?:alias\.|push\.default|remote\.[^\s']*\.(?:push|mirror)|core\.(?:sshCommand|hooksPath|pager|editor|askPass|fsmonitor|gitProxy)|sequence\.editor|diff\.external|include\.path|includeIf\.[^\s']*\.path|credential\.[^\s']*helper|filter\.[^\s']*\.(?:clean|smudge|process)|difftool\.[^\s']*\.cmd|mergetool\.[^\s']*\.cmd|pager\.)/i.test(text);
}

function unsafePagerOrEditor(value) {
  if (!value) return false;
  if (/[$`]/.test(value) || /[;&|<>]/.test(value)) return true;
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length !== 1) return true;
  return !SAFE_GIT_HELPER.test(commandName(words[0]));
}

function noteGitHelpers(words, ctx) {
  const name = commandName(words[0] ?? '');
  if (name === 'unset') {
    for (const word of words.slice(1)) {
      if (ctx.gitHelpers) delete ctx.gitHelpers[word];
      if (word === 'GIT_DIR') delete ctx.gitDir;
    }
    return;
  }
  const assigns = ['export', 'declare', 'typeset', 'readonly', 'local'].includes(name)
    ? words.slice(1)
    : words.every((word) => /^[A-Za-z_]\w*=/.test(word)) ? words : [];
  for (const word of assigns) {
    const gitDir = /^GIT_DIR=([\s\S]*)$/.exec(word);
    if (gitDir) ctx.gitDir = gitDir[1];
    const match = GIT_HELPER_ENV.exec(word);
    if (!match) continue;
    ctx.gitHelpers ??= {};
    ctx.gitHelpers[match[1]] = match[2];
  }
}

function gitHelperLaunch(raw, ctx) {
  const helpers = { ...(ctx.gitHelpers ?? {}) };
  for (const word of [...raw, ...unwrap(raw)]) {
    const match = GIT_HELPER_ENV.exec(word);
    if (match) { helpers[match[1]] = match[2]; continue; }
    for (const piece of String(word).split(/\s+/)) {
      const inner = GIT_HELPER_ENV.exec(piece);
      if (inner) helpers[inner[1]] = inner[2];
    }
  }
  for (const key of ['GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_PAGER', 'GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_EXTERNAL_DIFF']) {
    if (Object.hasOwn(helpers, key)) return REASONS.gitOverride;
  }
  for (const key of ['PAGER', 'EDITOR', 'VISUAL']) {
    if (Object.hasOwn(helpers, key) && unsafePagerOrEditor(helpers[key])) return REASONS.gitOverride;
  }
  return null;
}

function commandAfterXargs(raw) {
  const start = raw.findIndex((word) => commandName(word) === 'xargs');
  if (start < 0) return raw;
  let i = start + 1;
  while (raw[i]?.startsWith('-') && raw[i] !== '-') {
    const opt = raw[i];
    i += WRAPPERS.xargs.includes(opt) ? 2 : 1;
  }
  return raw.slice(i);
}

function sedScripts(args) {
  const scripts = [];
  let sawScript = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-e' || arg === '--expression') { scripts.push(args[++i] ?? ''); sawScript = true; }
    else if (arg.startsWith('--expression=')) { scripts.push(arg.slice(13)); sawScript = true; }
    else if (/^-[^-]*e/.test(arg)) {
      const at = arg.indexOf('e');
      scripts.push(arg.slice(at + 1) || (args[++i] ?? ''));
      sawScript = true;
    }
    else if (arg === '-f' || arg === '--file' || arg.startsWith('--file=')) { if (!arg.startsWith('--file=')) i += 1; sawScript = true; }
    else if (arg.startsWith('-')) continue;
    else if (!sawScript) { scripts.push(arg); sawScript = true; }
  }
  return scripts;
}

function checkSed(args, ctx, depth) {
  for (const arg of sedScripts(args)) {
    for (const m of arg.matchAll(/(?:^|[;\n{}])\s*(?:\d+|\$|\/(?:\\.|[^/\n])*\/)?\s*e(?:\s+([^;\n]*))?/g)) {
      const command = (m[1] ?? '').trim();
      if (!command) return uninspectableCommand(ctx);
      const reason = checkLaunchedScript(command, ctx, depth, true);
      if (reason) return reason;
    }
    if (/(?:^|[;\n])\s*s(.).*\1.*\1[0-9gpiImM]*e/.test(arg)) {
      const reason = checkCode(arg, ctx, depth);
      if (reason) return reason;
      const at = arg.search(/\b(?:git|gh|firebase|gcloud)\b/);
      if (at >= 0) {
        const found = checkShell(arg.slice(at).replace(/\/[0-9gpiImMe]*$/, ''), { ...ctx }, depth + 1);
        if (found) return found;
      }
    }
  }
  return checkCode(sedScripts(args).join('\n'), ctx, depth);
}

const refName = (ref) => ref.replace(/^(refs\/)?heads\//, '');
const isProtected = (ref) => PROTECTED.has(refName(ref));
// Git accepts unambiguous abbreviations of long options.
const abbrev = (flag, full, min) => flag.length >= min && full.startsWith(flag);

function checkPush(args, ctx) {
  const positional = [];
  let tags = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') { positional.push(...args.slice(i + 1)); break; }
    if (arg.startsWith('--')) {
      const flag = arg.split('=')[0];
      if (flag.startsWith('--forc') || abbrev(flag, '--force', 4)) return REASONS.force;
      if (abbrev(flag, '--mirror', 4)) return REASONS.force;
      if (abbrev(flag, '--all', 4) || abbrev(flag, '--branches', 4) || abbrev(flag, '--prune', 5)) return REASONS.pushAll;
      if (flag === '--tags') tags = true;
      if (PUSH_VALUE_OPTS.has(arg)) i += 1;
    } else if (arg.startsWith('-') && arg.length > 1) {
      const cluster = arg.slice(1).split('o')[0];
      if (cluster.includes('f')) return REASONS.force;
      if (arg.endsWith('o') && arg.slice(1) === `${cluster}o`) i += 1;
    } else positional.push(arg);
  }

  const current = () => (ctx.branch ? { branch: ctx.branch, upstream: '' } : ctx.resolve(ctx.cwd));
  const specs = positional.slice(1);
  if (!specs.length) {
    if (tags) return null;
    if (ctx.cwdUnknown) return REASONS.pushMain;
    const { branch, upstream } = current();
    return isProtected(branch) || isProtected(upstream) ? REASONS.pushMain : null;
  }
  for (const spec of specs) {
    if (spec.startsWith('+')) return REASONS.force;
    if (spec === ':' || spec.includes('*')) return REASONS.pushAll;
    const colon = spec.lastIndexOf(':');
    const dest = colon >= 0 ? spec.slice(colon + 1) || spec.slice(0, colon) : spec;
    if (/\$\(|`/.test(dest)) {
      const literal = literalSubstitution(dest);
      if (literal === null) return REASONS.pushMain;
      if (literal !== dest) {
        if (/[$`]/.test(literal)) return REASONS.pushMain;
        // An unquoted substitution is split on whitespace, including newlines.
        for (const piece of literal.split(/\s+/).filter(Boolean)) {
          if (piece.startsWith('+')) return REASONS.force;
          const pieceColon = piece.lastIndexOf(':');
          const pieceDest = pieceColon >= 0 ? piece.slice(pieceColon + 1) || piece.slice(0, pieceColon) : piece;
          if (pieceDest === 'HEAD' || pieceDest === '@' || CURRENT_BRANCH_QUERY.test(pieceDest)) {
            if (ctx.cwdUnknown) return REASONS.pushMain;
            const { branch, upstream } = current();
            if (isProtected(branch) || (pieceColon < 0 && colon < 0 && isProtected(upstream))) return REASONS.pushMain;
            continue;
          }
          if (isProtected(pieceDest) || isProtected(piece)) return REASONS.pushMain;
        }
        continue;
      }
    }
    if (dest === 'HEAD' || dest === '@' || CURRENT_BRANCH_QUERY.test(dest)) {
      if (ctx.cwdUnknown) return REASONS.pushMain;
      const { branch, upstream } = current();
      if (isProtected(branch) || (colon < 0 && isProtected(upstream))) return REASONS.pushMain;
      continue;
    }
    if (/[$`]/.test(dest)) return REASONS.pushMain;
    if (isProtected(dest)) return REASONS.pushMain;
  }
  return null;
}

function sameDirectory(value) {
  return ['', '.', './', '$(pwd)', '`pwd`', '$PWD', '${PWD}'].includes(value);
}

function relativeGitDir(value) {
  return value === '.git' || value === './.git';
}

function shellGitDir(value) {
  return ['$(pwd)/.git', '$PWD/.git', '${PWD}/.git'].includes(value);
}

function sameCheckoutPath(cwd, other) {
  const left = resolvePath(cwd, '.');
  const right = resolvePath(other, '.');
  return left === right || right === resolvePath(left, '.git') || left === resolvePath(right, '.git');
}

const GIT_HOOKS = {
  commit: ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'],
  push: ['pre-push'],
  'send-pack': ['pre-push'],
  merge: ['pre-merge-commit', 'commit-msg', 'post-merge'],
};

function checkGitHooks(sub, ctx, depth) {
  const names = GIT_HOOKS[sub];
  if (!names || ctx.cwdUnknown) return null;
  const configured = gitOut(ctx.cwd, ['config', '--get', 'core.hooksPath']);
  const resolved = gitOut(ctx.cwd, ['rev-parse', '--git-path', 'hooks']);
  const dir = configured ? resolvePath(ctx.cwd, configured) : resolved ? resolvePath(ctx.cwd, resolved) : resolvePath(ctx.cwd, '.git/hooks');
  for (const hook of names) {
    const file = joinPath(dir, hook);
    try {
      if (!(statSync(file).mode & 0o111)) continue;
    } catch { continue; }
    const text = readScriptText(file, { cwd: ctx.cwd });
    if (!text) continue;
    const reason = checkShell(text, copyCtx(ctx), depth + 1);
    if (reason) return reason;
  }
  return null;
}

function joinPath(dir, name) {
  return path.join(dir, name);
}

function checkGit(args, ctx, depth = 0) {
  const local = { ...ctx };
  let i = 0;
  while (args[i]?.startsWith('-')) {
    const opt = args[i];
    const value = args[i + 1] ?? '';
    if (opt === '-C') {
      if (!value || (/[$`]/.test(value) && !sameDirectory(value))) { local.branch = null; local.cwdUnknown = true; }
      else if (!sameDirectory(value)) { local.cwd = resolvePath(local.cwd, value); local.branch = null; }
    }
    if (opt === '-c' && dangerousGitKey(value.split('=')[0])) return REASONS.gitOverride;
    const envSpec = opt.startsWith('--config-env=') ? opt.slice(13) : opt === '--config-env' ? value : '';
    if (envSpec && dangerousGitKey(envSpec.split('=')[0])) return REASONS.gitOverride;
    if (opt === '--git-dir' || opt.startsWith('--git-dir=')) {
      const dir = opt.startsWith('--git-dir=') ? opt.slice(10) : value;
      if (!dir || (/[$`]/.test(dir) && !shellGitDir(dir))) local.branch = null, local.cwdUnknown = true;
      else if (shellGitDir(dir)) local.cwd = ctx.cwd;
      else if (!relativeGitDir(dir)) { local.cwd = resolvePath(local.cwd, dir); local.branch = null; }
    }
    i += GIT_VALUE_OPTS.has(opt) ? 2 : 1;
  }
  if (ctx.gitDir) {
    if (/[$`]/.test(ctx.gitDir)) { local.branch = null; local.cwdUnknown = true; }
    else if (!relativeGitDir(ctx.gitDir)) { local.cwd = resolvePath(local.cwd, ctx.gitDir); local.branch = null; }
  }
  let sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub) return null;
  const expandedSub = expandGuardedVerb(sub, local);
  if (expandedSub === null) return uninspectableCommand(local);
  sub = expandedSub;

  if (['merge', 'merge-recursive', 'merge-octopus', 'merge-ours', 'merge-resolve', 'merge-subtree'].includes(sub)) {
    if (rest.length === 1 && ['--abort', '--quit', '--help', '-h'].includes(rest[0])) return null;
    return REASONS.merge;
  }
  if (sub === 'push' || sub === 'send-pack') return checkPush(rest, local) || checkGitHooks(sub, local, depth);
  if (sub === 'subtree' && rest.includes('push')) return checkPush(rest.slice(rest.indexOf('push') + 1), local) || checkGitHooks('push', local, depth);
  if (sub === 'credential' && rest.includes('fill')) return REASONS.secret;
  if (sub.startsWith('credential-') && rest.includes('get')) return REASONS.secret;
  if (sub === 'config' && !rest.some((a) => /^(--get.*|get|--unset.*|unset|--list|-l|list)$/.test(a))) {
    const key = rest.findIndex((a) => dangerousGitKey(a));
    if (key >= 0 && rest.length > key + 1) return REASONS.gitOverride;
  }
  const sameCheckout = !local.cwdUnknown && sameCheckoutPath(ctx.cwd, local.cwd);
  if (sameCheckout && sub === 'branch' && rest.some((a) => a === '-M' || a === '-m' || a === '--move' || a.startsWith('-M') || a.startsWith('-m'))) {
    const names = rest.filter((a) => !a.startsWith('-'));
    const current = ctx.branch || ctx.resolve(ctx.cwd).branch;
    if (names.length === 1) ctx.branch = names[0];
    else if (names.length >= 2 && names[0] === current) ctx.branch = names[1];
  }
  if (sameCheckout && sub === 'symbolic-ref') {
    const names = [];
    for (let n = 0; n < rest.length; n += 1) {
      if (rest[n] === '-m' || rest[n] === '--reason') { n += 1; continue; }
      if (rest[n].startsWith('-')) continue;
      names.push(rest[n]);
    }
    if (names[0] === 'HEAD' && names[1]) ctx.branch = names[1].replace(/^refs\/heads\//, '');
  }
  if (sub === 'checkout' || sub === 'restore' || sub === 'switch') {
    if (local.cwdUnknown) return REASONS.hookWrite;
    const files = rest.includes('--') ? rest.slice(rest.indexOf('--') + 1) : rest.filter((arg) => !arg.startsWith('-'));
    if (files.some((file) => hookGuardPath(file, local) || destinationTouchesGuard(file, local))) return REASONS.hookWrite;
  }
  if (sub === 'reset' && rest.includes('--hard') && destinationTouchesGuard('.', local)) return REASONS.hookWrite;
  if (sub === 'stash') {
    const stashAction = rest.find((arg) => !arg.startsWith('-')) ?? 'push';
    if (['push', 'pop', 'apply', 'save'].includes(stashAction) && destinationTouchesGuard('.', local)) return REASONS.hookWrite;
  }
  if (sameCheckout && (sub === 'checkout' || sub === 'switch')) {
    const flag = rest.findIndex((a) => ['-b', '-B', '-c', '-C', '--create', '--orphan'].includes(a));
    const target = flag >= 0 ? rest[flag + 1] : rest.find((a) => !a.startsWith('-'));
    if (target && !rest.includes('--') && !rest.includes('--detach') && !rest.includes('-d')) ctx.branch = target;
  }
  if (GIT_READS.has(sub)) {
    if (sub === 'log' && !rest.some((a) => /^(-p|-u|--patch|-L|--cc|-c)/.test(a))) return null;
    const files = sub === 'grep' ? grepFiles(rest) : rest;
    for (const file of files) {
      if (file.startsWith(':!') || file.startsWith(':^') || file.startsWith(':(exclude)')) continue;
      // `git show <rev>:<path>` names the file after the colon.
      if (isSecretArg(file.slice(file.lastIndexOf(':') + 1))) return REASONS.secret;
    }
  }
  if (['commit', 'tag', 'notes'].includes(sub)) {
    for (let n = 0; n < rest.length; n += 1) {
      const arg = rest[n];
      const file = arg === '-F' || arg === '--file' ? rest[n + 1] ?? '' : arg.startsWith('--file=') ? arg.slice(7) : /^-F.+/.test(arg) ? arg.slice(2) : '';
      if (file && isSecretArg(file)) return REASONS.secret;
    }
  }
  return checkGitHooks(sub, local, depth);
}

/** Expands a simple guarded verb, or returns null when the verb stays unresolved. */
function expandGuardedVerb(word, ctx) {
  const value = String(word ?? '');
  if (!/[$`]/.test(value)) return value;
  const assigned = resolveAssigned(value, ctx);
  if (assigned && !/[$`]/.test(assigned)) return assigned;
  const sub = /^\$\(([\s\S]*)\)$|^`([^`]*)`$/.exec(value);
  if (sub) {
    const { commands } = parse(sub[1] ?? sub[2] ?? '');
    if (commands.length === 1) {
      const got = producerOutput(commands[0], { words: [], inputs: [], bodies: [] }, ctx);
      if ('text' in got) {
        const text = got.text.trim();
        if (text && !/[$`]/.test(text) && !/\s/.test(text)) return text;
      }
    }
  }
  return null;
}

function resolvePath(cwd, target) {
  const expanded = target.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
  return path.resolve(cwd, expanded);
}

// ---------------------------------------------------------------- GitHub

const PROTECTION_PATH = /(^|\/)branches\/.+\/protection(\/|$|\?)|(^|\/)rulesets(\/|$|\?)|branch.?protection/i;
const MERGE_PATH = /(^|\/)pulls\/[^/]+\/merge(\/|$|\?)|(^|\/)repos\/[^/]+\/[^/]+\/merges(\/|$|\?)/i;
const REF_PATH = /(^|\/)git\/refs\/heads\/(main|master)(\?|$)/i;
const GQL_PROTECTION = /\b(create|update|delete)(BranchProtectionRule|RepositoryRuleset)\b/i;
const GQL_MERGE = /\b(mergePullRequest|enablePullRequestAutoMerge|mergeBranch|enqueuePullRequest)\b/i;

function checkApiWrite(endpoint, body) {
  let route = endpoint.replace(/^https?:\/\/[^/]+/i, '');
  try { route = decodeURIComponent(route); } catch { /* keep raw */ }
  if (PROTECTION_PATH.test(route)) return REASONS.protection;
  if (MERGE_PATH.test(route)) return REASONS.prMerge;
  if (REF_PATH.test(route)) return REASONS.pushMain;
  if (/(^|\/)git\/refs\/?(\?|$)/.test(route) && /refs\/heads\/(main|master)\b/.test(body)) return REASONS.pushMain;
  if (/(^|\/)repos\/[^/]+\/[^/]+\/contents\//.test(route)) {
    const branch = /["']?branch["']?\s*[=:]\s*["']?([^"'\s,}]+)/.exec(body)?.[1];
    if (!branch || isProtected(branch)) return REASONS.pushMain;
  }
  return null;
}

function readableLabelName(value) {
  return /^[A-Za-z][A-Za-z0-9._-]*$/.test(value) && !/^(?:LA_|MDU6)/i.test(value) && value.length < 40;
}

function checkGraphqlLabels(body) {
  const adds = /\baddLabelsToLabelable\b/i.test(body);
  const updates = /\bupdateIssue\b/i.test(body) && /\blabelIds\b/i.test(body);
  if (!adds && !updates) return null;
  if (/\bapproved\b/i.test(body)) return REASONS.approve;
  const chunks = [...body.matchAll(/labelIds\s*[:=]\s*\[([^\]]*)\]/gi)].map((match) => match[1]);
  if (!chunks.length) return REASONS.approve;
  for (const chunk of chunks) {
    if (/[$`]/.test(chunk)) return REASONS.approve;
    const values = [...chunk.matchAll(/["']([^"']*)["']/g)].map((match) => match[1]);
    if (!values.length) return REASONS.approve;
    for (const value of values) {
      if (!readableLabelName(value) || /^approved$/i.test(value)) return REASONS.approve;
    }
  }
  return null;
}

function checkGraphql(body) {
  if (GQL_PROTECTION.test(body)) return REASONS.protection;
  if (GQL_MERGE.test(body)) return REASONS.prMerge;
  if (/\b(updateRef|deleteRef|createCommitOnBranch|updateRefs)\b/.test(body)) return REASONS.pushMain;
  return checkGraphqlLabels(body);
}

/** Checks a request body as written and after the decoding that curl and JSON apply. */
function checkGraphqlBody(body) {
  const decoded = body
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[nrtbf]/g, ' ');
  let url = decoded;
  try { url = decodeURIComponent(decoded.replace(/\+/g, ' ')); } catch { /* keep raw */ }
  // `curl -d @file` strips line breaks and NULs, which can join a split name.
  for (const text of [body, decoded, url, decoded.replace(/[\r\n\0]/g, '')]) {
    const reason = checkGraphql(text);
    if (reason) return reason;
  }
  return null;
}

const MAX_BODY_BYTES = 1024 * 1024;
const STDIN_PATHS = /^(-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/;
const READERS = new Set(['cat', 'echo', 'printf', 'ls', 'stat', 'test', '[', 'wc', 'head', 'tail', 'grep', 'jq', 'cd']);

const uninspectable = (ctx) => (ctx.prose ? null : REASONS.graphqlBody);

/** True when another command on the same line may change `file` before `cmd` reads it. */
function mayRewrite(file, cmd, ctx) {
  const base = path.basename(file);
  const line = ctx.line ?? [];
  const at = line.indexOf(cmd);
  const looped = line.some((c) => ['while', 'until', 'for', 'select'].includes(c.words[0]));
  const others = [...(ctx.outer ?? []), ...(looped || at < 0 ? line.filter((c) => c !== cmd) : line.slice(0, at))];
  return others.some((c) => {
    if ((c.outputs ?? []).some((out) => path.basename(out) === base || /[$`]/.test(out))) return true;
    const [bin = '', ...args] = unwrap(c.words);
    return !READERS.has(commandName(bin)) && args.some((a) => a.includes(base));
  });
}

/** Returns { text } for a body file, or { reason } when it cannot or must not be read. */
function readBodyFile(file, cmd, ctx) {
  if (!file) return { reason: uninspectable(ctx) };
  if (isSecretPath(file)) return { reason: REASONS.secret };
  if (ctx.cwdUnknown && !path.isAbsolute(file)) return { reason: uninspectable(ctx) };
  const full = resolvePath(ctx.cwd, file);
  if (/[$`*?[]/.test(file.replace(/^\$\{?HOME\}?(?=\/)/, '')) || mayRewrite(file, cmd, ctx)) return { reason: uninspectable(ctx) };
  try {
    const real = realpathSync(full);
    if (isSecretPath(real)) return { reason: REASONS.secret };
    const stat = statSync(real);
    if (!stat.isFile() || stat.size > MAX_BODY_BYTES) return { reason: uninspectable(ctx) };
    const text = readFileSync(real, 'utf8');
    return hasSecretContent(text) ? { reason: REASONS.secret } : { text };
  } catch {
    return { reason: uninspectable(ctx) };
  }
}

/** Returns the output of a simple producer such as `cat file` or `echo text`. */
function producerOutput(producer, cmd, ctx) {
  const [bin = '', ...args] = producer.words;
  const name = commandName(bin);
  if (!bin || name === 'cat') {
    const files = args.filter((a) => a !== '--');
    if (!files.length || (files.length === 1 && files[0] === '-')) return stdinBody(producer, cmd, ctx);
    const parts = [];
    for (const file of files) {
      const got = readBodyFile(file, cmd, ctx);
      if (!('text' in got)) return got;
      parts.push(got.text);
    }
    return { text: parts.join('') };
  }
  if (name === 'echo' || name === 'printf') {
    const text = args.join(' ');
    // Escapes, expansions, and format directives can assemble a name at run time.
    if (/[$`]/.test(text)) return { reason: uninspectable(ctx) };
    if (name === 'printf') {
      const formatArgs = args[0] === '--' ? args.slice(1) : args;
      const decoded = decodePrintf(formatArgs[0] ?? '', formatArgs.slice(1));
      return decoded === null ? { reason: uninspectable(ctx) } : { text: decoded };
    }
    const spoken = [];
    for (const arg of args) {
      if (!spoken.length && (arg === '--' || /^-[neE]+$/.test(arg))) continue;
      spoken.push(arg);
    }
    const spokenText = spoken.join(' ');
    if (/[\\]/.test(spokenText)) return { reason: uninspectable(ctx) };
    return { text: `${spokenText}\n` };
  }
  return { reason: uninspectable(ctx) };
}

function stdinBody(source, cmd, ctx) {
  const last = source.stdin?.at(-1);
  if (last?.file) return readBodyFile(last.file, cmd, ctx);
  if (last && 'text' in last) {
    if (last.expand) {
      const reason = checkInlineBody(last.text, cmd, ctx);
      if (reason) return { reason };
    }
    return { text: last.text };
  }
  if (source.piped) return producerOutput(source.piped, cmd, ctx);
  return { reason: uninspectable(ctx) };
}

function checkBody(got) {
  return 'text' in got ? checkGraphqlBody(got.text) : got.reason;
}

function checkBodySource(file, cmd, ctx) {
  return checkBody(STDIN_PATHS.test(file) ? stdinBody(cmd, cmd, ctx) : readBodyFile(file, cmd, ctx));
}

/** Checks substitutions inside an inline body by reading the files they name. */
function shellVariableOnly(value) {
  return /^\$\{?[A-Za-z_]\w*\}?$/.test(value.trim());
}

function checkInlineBody(value, cmd, ctx, field = '') {
  const direct = checkGraphqlBody(value);
  if (direct) return direct;
  const queryField = !field || field === 'query';
  if ((queryField && shellVariableOnly(value)) || /"query"\s*:\s*"\$\{?[A-Za-z_]/.test(value) || /(?:^|[\s=])query=\$\{?[A-Za-z_]/.test(value)) {
    return uninspectable(ctx);
  }
  for (const m of value.matchAll(/\$\(([\s\S]*?)\)|`([^`]*)`/g)) {
    const inner = m[1] ?? m[2];
    const { commands } = parse(inner);
    if (!commands.length) continue;
    if (commands.length > 1) return uninspectable(ctx);
    const command = commands[0];
    const name = commandName(command.words[0] ?? '');
    if (!name || name === 'cat' || name === 'echo' || name === 'printf') {
      const reason = checkBody(producerOutput(command, cmd, ctx));
      if (reason) return reason;
      continue;
    }
    const files = [...command.words.slice(1), ...(command.inputs ?? [])].filter((w) => w && w !== '--' && !w.startsWith('-') && !/^[a-z]+:\/\//i.test(w));
    let saw = false;
    for (const file of files) {
      const full = resolvePath(ctx.cwd, file);
      try { if (!statSync(full).isFile()) continue; } catch { continue; }
      saw = true;
      const reason = checkBody(readBodyFile(file, cmd, ctx));
      if (reason) return reason;
    }
    if (!saw) return uninspectable(ctx);
  }
  return null;
}

const GH_API_VALUES = new Set(['-H', '--header', '-q', '--jq', '-t', '--template', '-p', '--preview', '--cache', '--hostname']);
const GH_SHORT = { f: '--raw-field', F: '--field', X: '--method', H: '--header', q: '--jq', t: '--template', p: '--preview' };

/** Normalizes one gh api option to [flag, value, consumed]. */
function ghOption(args, i) {
  const arg = args[i];
  let m = /^(--[\w-]+)(?:=([\s\S]*))?$/.exec(arg);
  if (m) {
    const takes = GH_API_VALUES.has(m[1]) || ['--method', '--field', '--raw-field', '--input'].includes(m[1]);
    if (!takes) return [m[1], undefined, 0];
    return m[2] === undefined ? [m[1], args[i + 1] ?? '', 1] : [m[1], m[2], 0];
  }
  m = /^-i*([fFXHqtp])=?([\s\S]*)$/.exec(arg);
  if (m) return m[2] ? [GH_SHORT[m[1]], m[2], 0] : [GH_SHORT[m[1]], args[i + 1] ?? '', 1];
  return [arg, undefined, 0];
}

function isGraphqlEndpoint(endpoint) {
  let route = endpoint.replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, '');
  try { route = decodeURIComponent(route); } catch { /* keep raw */ }
  return /(^|\/)graphql\/*$/i.test(route);
}

function checkGhApi(args, cmd, ctx) {
  let method = '';
  let endpoint = '';
  const fields = [];
  const sources = [];
  let hasBody = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) { if (!endpoint) endpoint = arg; continue; }
    const [flag, value, used] = ghOption(args, i);
    i += used;
    if (flag === '--method') method = value;
    else if (flag === '--input') { hasBody = true; fields.push(value); sources.push({ file: value }); }
    else if (flag === '--field' || flag === '--raw-field') {
      hasBody = true;
      fields.push(value);
      const eq = value.indexOf('=');
      const content = value.slice(eq + 1);
      if (flag === '--field' && eq >= 0 && content.startsWith('@')) sources.push({ file: content.slice(1) });
      else sources.push({ inline: content, field: value.slice(0, eq) });
    }
  }
  const body = [...fields, ...cmd.bodies].join('\n');
  if (isGraphqlEndpoint(endpoint)) {
    const reason = checkGraphqlBody(body);
    if (reason) return reason;
    for (const source of sources) {
      const found = 'file' in source ? checkBodySource(source.file, cmd, ctx) : checkInlineBody(source.inline, cmd, ctx, source.field);
      if (found) return found;
    }
    return null;
  }
  method = (method || (hasBody ? 'POST' : 'GET')).toUpperCase();
  if (method === 'GET' || method === 'HEAD') return null;
  if (labelsRoute(endpoint) || issueLabelWrite(endpoint, [body, ...fields].join('\n'))) {
    const got = readLabelSources(sources, cmd, ctx);
    if (got.reason) return got.reason;
    if (labelBodyAddsApproved([body, got.text].join('\n'), endpoint)) return REASONS.approve;
  } else if (addsApprovedLabel([endpoint, ...fields])) return REASONS.approve;
  const expanded = expandWriteTarget(endpoint);
  if (expanded === null) return uninspectableCommand(ctx);
  return checkApiWrite(expanded, body);
}

function labelsRoute(endpoint) {
  const route = String(endpoint).replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, '');
  return /\/labels\/?$/.test(route);
}

function issueLabelWrite(endpoint, body) {
  const route = String(endpoint).replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, '');
  return /\/(issues|pulls)\/\d+\/?$/.test(route) && (/"labels"\s*:/.test(body) || /(?:^|[\s&])labels(?:\[\])?=/.test(body));
}

/** Expands a simple `$(cat file)` or backtick body so a labels write can be checked. */
function substitutionBodies(text) {
  const bodies = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '$' && text[i + 1] === '(') {
      let depth = 1;
      let quote = '';
      let j = i + 2;
      for (; j < text.length && depth; j += 1) {
        const ch = text[j];
        if (quote) {
          if (ch === '\\' && quote === '"') { j += 1; continue; }
          if (ch === quote) quote = '';
          continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
      }
      if (depth) return null;
      bodies.push({ raw: text.slice(i, j), inner: text.slice(i + 2, j - 1) });
      i = j - 1;
      continue;
    }
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end < 0) return null;
      bodies.push({ raw: text.slice(i, end + 1), inner: text.slice(i + 1, end) });
      i = end;
    }
  }
  return bodies;
}

function expandLabelBody(value, cmd, ctx) {
  const text = String(value ?? '');
  if (!/[$`]/.test(text)) return { text };
  const matches = substitutionBodies(text);
  if (!matches?.length) return { reason: uninspectableCommand(ctx) };
  let expanded = text;
  for (const match of matches) {
    const { commands } = parse(match.inner);
    if (commands.length !== 1) return { reason: uninspectableCommand(ctx) };
    const got = producerOutput(commands[0], cmd, ctx);
    if (!('text' in got)) return { reason: uninspectableCommand(ctx) };
    expanded = expanded.replace(match.raw, got.text);
  }
  if (/[$`]/.test(expanded)) return { reason: uninspectableCommand(ctx) };
  return { text: expanded };
}

function curlConfigFiles(text) {
  const files = [];
  for (const match of String(text).matchAll(/(?:^|[\s=])@(?:"([^"]+)"|'([^']+)'|([^\s"']+))/g)) {
    files.push(match[1] ?? match[2] ?? match[3]);
  }
  return files;
}

function expandCurlConfig(text, cmd, ctx) {
  let expanded = String(text);
  for (const file of curlConfigFiles(expanded)) {
    if (file === '-') continue;
    const got = readBodyFile(file, cmd, ctx);
    if (!('text' in got)) return got;
    expanded += `\n${got.text}`;
  }
  return { text: expanded };
}

function readLabelSources(sources, cmd, ctx) {
  const parts = [];
  for (const source of sources) {
    if (source.opaque) return { reason: uninspectableCommand(ctx) };
    let text = '';
    if ('inline' in source) text = source.inline;
    else if ('file' in source) {
      const got = STDIN_PATHS.test(source.file) || source.file === '-' ? stdinBody(cmd, cmd, ctx) : readBodyFile(source.file, cmd, ctx);
      if (!('text' in got)) return { reason: got.reason };
      text = got.text;
    } else continue;
    // `@file` is a curl config reference. A labels body can mention `@name` as ordinary text.
    const expanded = expandLabelBody(text, cmd, ctx);
    if (!('text' in expanded)) return { reason: expanded.reason };
    parts.push(expanded.text.replace(/\\"/g, '"').replace(/\\'/g, "'"));
  }
  return { text: parts.join('\n') };
}

function addsApprovedLabel(args) {
  const text = args.join(' ');
  if (!/(?:^|\s)(?:--add-label(?:=|\s+)|labels(?:\[\])?=)/.test(text) && !args.some((arg) => /\/labels\/?$/.test(arg))) return false;
  return args.some((arg) => /(^|[=,\s"'\[])approved($|[,\s"'\]])/.test(arg));
}

/** True only when `approved` is a label value, not a word in a title or body. */
function labelBodyAddsApproved(text, endpoint = '') {
  const body = String(text).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\"/g, '"').replace(/\\'/g, "'");
  for (const match of body.matchAll(/["']?labels["']?\s*:\s*(\[[^\]]*\]|"[^"]*"|'[^']*')/gi)) {
    if (/(^|[\[,\s"'])approved($|[\]\s,"'])/i.test(match[1])) return true;
  }
  for (const match of body.matchAll(/(?:^|[\s&])labels(?:\[\])?=([^\s&"']*)/gi)) {
    if (match[1].split(',').some((part) => part.trim().toLowerCase() === 'approved')) return true;
  }
  if (!labelsRoute(endpoint)) return false;
  for (const match of body.matchAll(/(?:^|[\s=])(\[[^\]]*\])/g)) {
    if (/(^|[\[,\s"'])approved($|[\]\s,"'])/i.test(match[1])) return true;
  }
  return /(?:^|[\s=])["']approved["'](?:\s|$)/i.test(body) || /(?:^|[\s=])approved(?:\s|$)/i.test(body.trim());
}

function checkGh(args, cmd, ctx) {
  const secret = checkSecretArgs('gh', args);
  if (secret) return secret;
  const leaked = secretExpansion([...args, ...(cmd.bodies ?? []), ...(cmd.inputs ?? [])].join('\n'));
  if (leaked) return leaked;
  const positional = [];
  for (let i = 0; i < args.length && positional.length < 2; i += 1) {
    if (['-R', '--repo', '--hostname'].includes(args[i])) i += 1;
    else if (!args[i].startsWith('-')) positional.push(args[i]);
    if (positional[0] === 'api') return checkGhApi(args.slice(i + 1), cmd, ctx);
  }
  let [group, action] = positional;
  if (group && /[$`]/.test(group)) {
    const expanded = expandGuardedVerb(group, ctx);
    if (expanded === null) return uninspectableCommand(ctx);
    group = expanded;
    if (group === 'api') return checkGhApi(args.slice(args.indexOf(positional[0]) + 1), cmd, ctx);
  }
  if (action && /[$`]/.test(action)) {
    const expanded = expandGuardedVerb(action, ctx);
    if (expanded === null) return uninspectableCommand(ctx);
    action = expanded;
  }
  if (group === 'pr' && action === 'merge') return REASONS.prMerge;
  if (group === 'alias' && action && action !== 'list') return REASONS.gitOverride;
  if (group === 'config' && args.some((arg) => /^aliases\./i.test(arg) || arg === 'set' && args.some((item) => /^aliases\./i.test(item)))) return REASONS.gitOverride;
  const knownGh = new Set(['agent-task', 'alias', 'api', 'attestation', 'auth', 'browse', 'cache', 'codespace', 'completion', 'config', 'copilot', 'discussion', 'event', 'extension', 'gist', 'gpg-key', 'help', 'issue', 'label', 'licenses', 'org', 'pr', 'preview', 'project', 'release', 'repo', 'ruleset', 'run', 'search', 'secret', 'skill', 'ssh-key', 'status', 'variable', 'workflow']);
  if (group && !knownGh.has(group)) return uninspectableCommand(ctx);
  const labelWrite = action === 'create' || action === 'edit';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const addLabel = arg === '--add-label' || arg === '--remove-label' || arg.startsWith('--add-label=');
    const namedLabel = labelWrite && (arg === '--label' || arg === '-l' || arg.startsWith('--label=') || /^-l.+/.test(arg));
    const label = arg === '--add-label' || arg === '--remove-label' || (labelWrite && (arg === '--label' || arg === '-l')) ? args[i + 1] ?? ''
      : arg.startsWith('--add-label=') ? arg.slice(12)
      : labelWrite && arg.startsWith('--label=') ? arg.slice(8)
      : labelWrite && /^-l.+/.test(arg) ? arg.slice(2) : '';
    if (!label || arg === '--remove-label' || (!addLabel && !namedLabel)) continue;
    let name = label;
    if (/[$`]/.test(name)) {
      const expanded = expandGuardedVerb(name, ctx);
      if (expanded === null) return uninspectableCommand(ctx);
      name = expanded;
    }
    if (name.split(',').some((part) => /^approved$/i.test(part.trim()))) return REASONS.approve;
  }
  if (addsApprovedLabel(args)) return REASONS.approve;
  if (group === 'auth' && (action === 'token' || args.some((a) => a === '-t' || a.startsWith('--show-token')))) return REASONS.secret;
  if (group === 'auth' && action === 'git-credential' && args.includes('get')) return REASONS.secret;
  if (group === 'repo' && action === 'sync') return REASONS.pushMain;
  return null;
}

const CURL_BODY_OPTS = ['data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode', 'json', 'upload-file', 'form', 'form-string', 'url-query', 'config', 'variable'];
const CURL_SHORT = { d: 'data', T: 'upload-file', F: 'form', K: 'config' };
const CURL_SHORT_VALUES = 'AbcCdDeEFHKmoPQrtTuUwxXyYz';

/** Body sources of one curl option: files to read or inline text. */
function curlSource(opt, value) {
  if (opt === 'upload-file') return value === '.' ? { file: '-' } : { file: value };
  if (opt === 'config') return { file: value };
  if (opt === 'data-raw' || opt === 'form-string') return { inline: value };
  if (opt === 'data-urlencode' || opt === 'url-query' || opt === 'variable') {
    const m = /^[^=@]*@([\s\S]+)$/.exec(opt === 'url-query' ? value.replace(/^\+/, '') : value);
    return m ? { file: m[1] } : { inline: value };
  }
  if (opt === 'form') {
    const m = /^[^=]*=[@<]("[^"]*"|[^;]*)/.exec(value);
    return m ? { file: m[1].replace(/^"|"$/g, '') } : { inline: value };
  }
  return value.startsWith('@') ? { file: value.slice(1) } : { inline: value };
}

function httpSources(name, args, cmd) {
  const sources = [];
  if (name === 'curl') {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg.startsWith('--')) {
        const [flag, ...attached] = arg.slice(2).replace(/^expand-/, '').split('=');
        // curl accepts unambiguous prefixes of long options.
        const matches = CURL_BODY_OPTS.includes(flag) ? [flag] : flag ? CURL_BODY_OPTS.filter((o) => o.startsWith(flag)) : [];
        if (!matches.length) continue;
        const value = attached.length ? attached.join('=') : args[++i] ?? '';
        for (const opt of matches) sources.push(curlSource(opt, value));
      } else if (arg.startsWith('-')) {
        for (let j = 1; j < arg.length; j += 1) {
          if (!CURL_SHORT_VALUES.includes(arg[j])) continue;
          const value = arg.slice(j + 1) || (args[++i] ?? '');
          if (CURL_SHORT[arg[j]]) sources.push(curlSource(CURL_SHORT[arg[j]], value));
          break;
        }
      }
    }
  } else if (name === 'wget') {
    for (let i = 0; i < args.length; i += 1) {
      const m = /^--(p[\w-]*|b[\w-]*)(?:=([\s\S]*))?$/.exec(args[i]);
      if (!m) continue;
      const isFile = ['post-file', 'body-file'].some((o) => o.startsWith(m[1]));
      const isData = ['post-data', 'body-data'].some((o) => o.startsWith(m[1]));
      if (!isFile && !isData) continue;
      const value = m[2] ?? args[++i] ?? '';
      sources.push(isFile ? { file: value } : { inline: value });
    }
  } else {
    for (const arg of args) {
      const m = /^@(.+)$|^[^=:@/]+(?::?=@|=@)(.+)$/.exec(arg);
      if (m) sources.push({ file: m[1] ?? m[2] });
      else sources.push({ inline: arg });
    }
    // HTTPie sends redirected or piped stdin as the body.
    if (cmd.inputs.length || cmd.piped) sources.push({ file: '-' });
  }
  return sources;
}

function checkHttp(name, args, cmd, ctx) {
  if (name === 'curl') {
    const configs = [];
    for (let n = 0; n < args.length; n += 1) {
      const arg = args[n];
      if (arg === '-K' || arg === '--config') configs.push(args[n + 1] ?? '');
      else if (arg.startsWith('--config=')) configs.push(arg.slice(9));
      else if (/^-[^-]*K/.test(arg)) {
        const at = arg.indexOf('K');
        configs.push(arg.slice(at + 1) || (args[n + 1] ?? ''));
      }
    }
    for (const file of configs) {
      const raw = readBodyFile(file, cmd, ctx);
      if (!('text' in raw)) return raw.reason;
      const followed = expandCurlConfig(raw.text, cmd, ctx);
      if (!('text' in followed)) return followed.reason;
      const got = { text: followed.text };
      const text = `${got.text}\n${args.join('\n')}`;
      if (/api\.github\.com|uploads\.github\.com/i.test(text) || /github\.com/i.test(got.text)) {
        const configMethod = /(?:^|\n)\s*(?:request|-X)\s*=?\s*"?(PUT|POST|PATCH|DELETE)/i.exec(got.text)?.[1] ?? '';
        const methodAt = args.findIndex((a) => a === '-X' || a === '--request' || a.startsWith('-X') || a.startsWith('--request='));
        const argvMethod = methodAt < 0 ? '' : args[methodAt] === '-X' || args[methodAt] === '--request' ? args[methodAt + 1] ?? '' : args[methodAt].replace(/^(?:-X|--request=)/, '');
        const argvWrite = /^(PUT|POST|PATCH|DELETE)$/i.test(argvMethod);
        const hasBody = /(?:^|\n)\s*(?:data|data-raw|data-binary|form)\s*=/i.test(got.text)
          || args.some((a) => /^(-d|-F|-T|--data.*|--json|--form.*|--upload-file)/.test(a) || /^-[dFT]./.test(a));
        if (configMethod || argvWrite || hasBody) {
          for (const line of got.text.split('\n')) {
            const url = /https?:\/\/\S+/.exec(line)?.[0]?.replace(/["']$/, '');
            if (url) {
              const reason = checkApiWrite(url, `${got.text}\n${args.join('\n')}`);
              if (reason) return reason;
              if (labelsRoute(url) || issueLabelWrite(url, got.text)) {
                if (labelBodyAddsApproved(got.text, url)) return REASONS.approve;
              }
            }
          }
          if (/graphql/.test(got.text)) {
            const reason = checkGraphqlBody(got.text);
            if (reason) return reason;
          }
        }
      }
    }
  }
  const bodies = cmd.bodies;
  let method = '';
  let hasBody = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    let m;
    if (['-X', '--request', '--method'].includes(arg)) method = args[++i] ?? '';
    else if ((m = /^(?:-X|--request=|--method=)(.+)$/.exec(arg))) method = m[1];
    else if (/^(-d|-F|-T|--data.*|--json|--form.*|--upload-file|--post-.*|--body-.*)$/.test(arg) || /^-[dFT]./.test(arg)) hasBody = true;
    else if (/^(https?|xh)$/.test(name) && /^(GET|POST|PUT|PATCH|DELETE)$/i.test(arg)) method = arg;
  }
  const text = [...args, ...bodies].join('\n');
  method = (method || (hasBody ? 'POST' : 'GET')).toUpperCase();
  const leaked = secretExpansion(text);
  if (leaked) return leaked;
  const destinations = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--url') destinations.push(args[i + 1] ?? '');
    else if (arg.startsWith('--url=')) destinations.push(arg.slice(6));
    else if (/^https?:\/\//i.test(arg) || /github\.com/i.test(arg)) destinations.push(arg);
  }
  const write = method !== 'GET' && method !== 'HEAD';
  if (write) {
    const bodyFlags = /^(-d|-F|-T|-H|-u|-b|-A|-e|-o|-X|--data.*|--json|--form.*|--upload-file|--header|--user|--cookie|--output|--request|--proxy|--referer|--user-agent)$/;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      const flagged = arg === '--url' ? args[i + 1] ?? '' : arg.startsWith('--url=') ? arg.slice(6) : '';
      if (flagged) {
        const expanded = /[$`]/.test(flagged) ? expandWriteTarget(flagged) : flagged;
        if (expanded === null || /[$`]/.test(expanded)) return uninspectableCommand(ctx);
        const host = /^[a-z][a-z0-9+.-]*:\/\/([^/]*)/i.exec(expanded)?.[1];
        if (host === undefined || /[$`]/.test(host)) return uninspectableCommand(ctx);
        if (arg === '--url') i += 1;
        continue;
      }
      if (bodyFlags.test(arg)) { i += 1; continue; }
      if (arg.startsWith('-')) continue;
      const expanded = expandWriteTarget(arg);
      if (expanded !== null) continue;
      const host = /^[a-z][a-z0-9+.-]*:\/\/([^/]*)/i.exec(arg)?.[1];
      if (host === undefined && /^[$`]/.test(arg) && !destinations.length) return uninspectableCommand(ctx);
      if (host !== undefined && (/[$`]/.test(host) || /github\.com/i.test(arg))) return uninspectableCommand(ctx);
    }
  }
  if (!/api\.github\.com|uploads\.github\.com/i.test(text)) {
    if (write && !destinations.length && args.some((arg) => !arg.startsWith('-') && /^[$`]/.test(arg) && expandWriteTarget(arg) === null)) {
      return uninspectableCommand(ctx);
    }
    return null;
  }
  if (/graphql/.test(text)) {
    const reason = checkGraphqlBody(text);
    if (reason) return reason;
    for (const source of httpSources(name, args, cmd)) {
      const found = source.opaque ? uninspectable(ctx)
        : 'file' in source ? checkBodySource(source.file, cmd, ctx) : checkInlineBody(source.inline, cmd, ctx);
      if (found) return found;
    }
    return null;
  }
  if (method === 'GET' || method === 'HEAD') return null;
  for (const arg of destinations) {
    const expanded = expandWriteTarget(arg);
    if (expanded === null) return uninspectableCommand(ctx);
    if (labelsRoute(expanded) || issueLabelWrite(expanded, text)) {
      const got = readLabelSources(httpSources(name, args, cmd), cmd, ctx);
      if (got.reason) return got.reason;
      if (labelBodyAddsApproved([text, got.text].join('\n'), expanded)) return REASONS.approve;
    } else if (addsApprovedLabel([expanded, text])) return REASONS.approve;
    const reason = /github\.com/i.test(expanded) && checkApiWrite(expanded, text);
    if (reason) return reason;
  }
  return null;
}

// ---------------------------------------------------------------- deploy CLIs

function packageDir(args, cwd) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--prefix' || args[i] === '--cwd') return resolvePath(cwd, args[i + 1] ?? '.');
    const prefixed = /^--(?:prefix|cwd)=(.+)$/.exec(args[i]);
    if (prefixed) return resolvePath(cwd, prefixed[1]);
  }
  return cwd;
}

function readPackageScripts(dir) {
  try { return JSON.parse(readFileSync(resolvePath(dir, 'package.json'), 'utf8')).scripts ?? {}; }
  catch { return {}; }
}

function checkPackageRun(name, args, ctx, depth) {
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--') break;
    if (args[i] === '--prefix' || args[i] === '--cwd') { i += 1; continue; }
    if (args[i].startsWith('-')) continue;
    positional.push(args[i]);
  }
  const scripts = readPackageScripts(packageDir(args, ctx.cwd));
  let scriptName = '';
  if (positional[0] === 'run' || positional[0] === 'run-script') scriptName = positional[1] ?? '';
  else if (positional[0] === 'test' || positional[0] === 'start' || positional[0] === 'stop' || positional[0] === 'restart') scriptName = positional[0];
  else if (name !== 'npm' && positional[0] && scripts[positional[0]]) scriptName = positional[0];
  if (!scriptName) return null;
  for (const key of [`pre${scriptName}`, scriptName, `post${scriptName}`]) {
    if (!scripts[key]) continue;
    const reason = checkShell(String(scripts[key]), { ...copyCtx(ctx), cwd: packageDir(args, ctx.cwd) }, depth + 1);
    if (reason) return reason;
  }
  return null;
}

function checkMake(args, ctx, depth) {
  let file = 'Makefile';
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-f' || args[i] === '--file') { file = args[++i] ?? file; continue; }
    if (args[i].startsWith('-')) continue;
    targets.push(args[i]);
  }
  let text = '';
  try { text = readFileSync(resolvePath(ctx.cwd, file), 'utf8'); } catch { return null; }
  const rules = new Map();
  let current = '';
  for (const line of text.split('\n')) {
    const target = /^([A-Za-z0-9_.-]+)\s*:/.exec(line);
    if (target) { current = target[1]; if (!rules.has(current)) rules.set(current, []); continue; }
    if (current && line.startsWith('\t')) rules.get(current).push(line.slice(1));
  }
  const wanted = targets.length ? targets : [...rules.keys()].filter((name) => !name.startsWith('.')).slice(0, 1);
  for (const target of wanted) {
    for (const recipe of rules.get(target) ?? []) {
      const reason = checkShell(recipe.replace(/^[@+-]/, ''), copyCtx(ctx), depth + 1);
      if (reason) return reason;
    }
  }
  return null;
}

function checkFirebase(args, ctx = {}) {
  let sub = args.find((a, i) => !a.startsWith('-') && !['--project', '-P', '--config', '-c', '--account', '--token'].includes(args[i - 1]));
  if (!sub) return null;
  if (/[$`]/.test(sub)) {
    const expanded = expandGuardedVerb(sub, ctx);
    if (expanded === null) return REASONS.unresolved;
    sub = expanded;
  }
  return /^(deploy|hosting:clone|hosting:channel:deploy|apphosting:rollouts:create|functions:delete)$/.test(sub) ? REASONS.deploy : null;
}

function checkGcloud(args) {
  const words = args.filter((a, i) => !a.startsWith('-') && !['--project', '--region', '--account', '--configuration', '--format', '--impersonate-service-account'].includes(args[i - 1]));
  const [group, ...rest] = words.filter((w) => !['alpha', 'beta'].includes(w));
  if (['run', 'app', 'functions'].includes(group) && rest.some((w) => ['deploy', 'replace', 'update-traffic'].includes(w))) return REASONS.deploy;
  if (group === 'builds' && rest[0] === 'submit') return REASONS.deploy;
  if (group === 'firestore' && (rest.some((w) => ['import', 'export', 'delete', 'bulk-delete', 'restore', 'clone'].includes(w)) || /indexes composite create/.test(rest.join(' ')))) return REASONS.firestore;
  if (group === 'secrets' && rest.includes('access')) return REASONS.secret;
  if (group === 'auth' && rest.some((w) => /^print-(access|identity)-token$/.test(w))) return REASONS.secret;
  return null;
}

// ---------------------------------------------------------------- secret arguments

function isSecretArg(arg) {
  if (!arg || /^[a-z]+:\/\//i.test(arg)) return false;
  let value = arg;
  if (value.startsWith('-')) {
    const eq = value.indexOf('=');
    if (eq < 0) return false;
    value = value.slice(eq + 1);
  } else if (/^[A-Za-z_][\w.-]*=/.test(value)) value = value.slice(value.indexOf('=') + 1);
  value = value.replace(/^[@<]+/, '');
  if (!value) return false;
  // Prose can mention credential names. A spaced value is a path only with a separator, a credential filename, or a short credential basename.
  if (/\s/.test(value) && !/[\\/]/.test(value) && !isSecretFilename(value) && !isSpacedSecretName(value)) return false;
  // Treat `item.key` style property paths as data unless they look like key files.
  if (/\.key$/i.test(value) && !value.includes('/') && !/(priv|server|client|tls|ssl|api|secret|sign|service|ssh|auth|cert)/i.test(value)) return false;
  return isSecretPath(value);
}

function isSecretFilename(value) {
  const base = String(value).toLowerCase();
  if (base.startsWith('.env')) return !/^\.env\.(example|sample|template)$/.test(base);
  if (/\.(pem|key|p12|pfx|jks|keystore|ppk)$/.test(base)) return true;
  if (/^\.(netrc|git-credentials|pgpass)$/.test(base) || base === 'credentials' || base === '.npmrc') return true;
  if (/credentials?([._ -][^/]*)?\.json$/.test(base) || /adminsdk.*\.json$/.test(base)) return true;
  return /service[._ -]?account.*\.json$/.test(base);
}

/** A short spaced basename that isSecretPath still classifies as a credential. */
function isSpacedSecretName(value) {
  const words = String(value).trim().split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  if (!words.every((word) => /^[\w.@+-]+$/i.test(word))) return false;
  return isSecretPath(value);
}

/** File operands of a grep-like command, without its search pattern. */
function grepFiles(args) {
  const files = [];
  let pattern = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (['-e', '--regexp'].includes(arg)) { pattern = true; i += 1; }
    else if (['-f', '--file'].includes(arg)) { pattern = true; files.push(args[++i] ?? ''); }
    else if (['-A', '-B', '-C', '-m', '-t', '-T', '--type', '--max-count', '--context', '-g', '--glob', '--include', '--exclude', '--exclude-dir'].includes(arg)) i += 1;
    else if (arg.startsWith('-')) continue;
    else if (!pattern) pattern = true;
    else files.push(arg);
  }
  return files;
}

function checkSecretArgs(name, args) {
  if (METADATA_ONLY.has(name) || DATA_ONLY.has(name)) return null;
  let files = args;
  if (['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'jq', 'yq', 'sed', 'awk', 'gawk', 'mawk', 'nawk'].includes(name)) files = grepFiles(args);
  else if (name === 'cp' || name === 'mv') {
    const operands = args.filter((a) => !a.startsWith('-'));
    files = operands.slice(0, -1);
  }
  for (const file of files) {
    if (isSecretArg(file)) return REASONS.secret;
  }
  return null;
}

const SECRET_ENV = /(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|CREDENTIALS?)/i;

function secretExpansion(text) {
  for (const m of String(text).matchAll(/\$\{?([A-Za-z_]\w*)(:?\+)?/g)) {
    if (!m[2] && SECRET_ENV.test(m[1]) && /^[A-Z0-9_]+$/.test(m[1])) return REASONS.secret;
  }
  return null;
}

function checkEnvPrint(name, args) {
  if (name === 'printenv') {
    const names = args.filter((a) => a !== '--' && !a.startsWith('-'));
    return !names.length || names.some((a) => SECRET_ENV.test(a)) ? REASONS.secret : null;
  }
  if (name === 'env' && !args.some((a) => !a.startsWith('-') && !/^[A-Za-z_]\w*=/.test(a))) return REASONS.secret;
  if (name === 'echo' || name === 'printf') {
    for (const arg of args) {
      const leaked = secretExpansion(arg);
      if (leaked) return leaked;
    }
  }
  return null;
}

/** Inline interpreter code: look for embedded commands and secret file literals. */
/** Commands hidden in percent literals or a literal base64/hex payload. */
function hiddenCommands(code) {
  const commands = [];
  for (const match of code.matchAll(/%[qQwWxi]?[{\[(<]([^}\])>\n]+)[}\])>]/g)) commands.push(match[1]);
  const decoded = [];
  for (const match of code.matchAll(/\b(?:base64\.)?(?:b64decode|decodebytes|urlsafe_b64decode|decode64|urlsafe_decode64|strict_decode64)\s*\(\s*(?:b)?(['"])([A-Za-z0-9+/=_-]+)\1/g)) decoded.push(['base64', match[2]]);
  for (const match of code.matchAll(/Buffer\.from\s*\(\s*(['"])([A-Za-z0-9+/=_-]+)\1\s*,\s*(['"])base64(?:url)?\3/g)) decoded.push(['base64', match[2]]);
  for (const match of code.matchAll(/(['"])([0-9a-fA-F]{8,})\1[\s\S]{0,48}\.(?:pack|unpack)\s*\(\s*(['"])H\*\3/g)) decoded.push(['hex', match[2]]);
  for (const match of code.matchAll(/\b(?:bytes\.fromhex|Buffer\.from)\s*\(\s*(['"])([0-9a-fA-F]{8,})\1\s*(?:,\s*(['"])hex\3)?/g)) decoded.push(['hex', match[2]]);
  for (const [kind, encoded] of decoded) {
    const normalized = kind === 'base64' ? encoded.replace(/-/g, '+').replace(/_/g, '/') : encoded;
    const text = Buffer.from(normalized, kind).toString('utf8');
    if (text && !/[^\x09\x0a\x0d\x20-\x7e]/.test(text)) commands.push(text);
  }
  return commands;
}

function decodedAssignments(code) {
  const found = new Map();
  const decoder = /\b(?:b64decode|urlsafe_b64decode|decode64|urlsafe_decode64|fromhex|Buffer\.from)\b|\.pack\s*\(/;
  for (const match of code.matchAll(/\b([A-Za-z_]\w*)\s*=\s*([^\n;]+)/g)) {
    if (decoder.test(match[2])) found.set(match[1], match[2]);
  }
  return found;
}

function constructedCommands(code) {
  const commands = [];
  for (const match of code.matchAll(/\bfromCharCode\s*\(\s*([0-9,\s]+)\)/g)) {
    commands.push(match[1].split(',').map((part) => String.fromCharCode(Number(part.trim()))).join(''));
  }
  for (const match of code.matchAll(/\bchr\s*\(\s*[A-Za-z_]\w*\s*\)\s*for\s+[A-Za-z_]\w*\s+in\s+\[([0-9,\s]+)\]/g)) {
    commands.push(match[1].split(',').map((part) => String.fromCharCode(Number(part.trim()))).join(''));
  }
  return commands.filter((command) => command && !/[^\x09\x0a\x0d\x20-\x7e]/.test(command));
}

const PROCESS_LAUNCHER = /\b(?:os\.system|os\.popen|subprocess\.(?:run|call|Popen|check_output|check_call)|execSync|execFileSync|spawnSync|shell_exec|passthru|os\.execute|system|exec)\s*\(/g;

function balancedArgument(code, open) {
  let depth = 0;
  let quote = '';
  for (let i = open; i < code.length; i += 1) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  return code.slice(open + 1);
}

function launcherArguments(code) {
  const args = [];
  for (const match of code.matchAll(PROCESS_LAUNCHER)) {
    args.push(balancedArgument(code, match.index + match[0].length - 1));
  }
  return args;
}

function opaqueConstructedLaunch(code) {
  for (const arg of launcherArguments(code)) {
    if (/\b(?:fromCharCode|chr)\s*\(/.test(arg) && constructedCommands(arg).length === 0) return true;
  }
  return false;
}

function opaqueEncodedLaunch(code) {
  const launcher = /\b(?:os\.system|os\.popen|execSync|execFileSync|spawnSync|shell_exec|passthru|os\.execute|system|exec)\s*\(([\s\S]*?)\)/g;
  const decoder = /\b(?:b64decode|urlsafe_b64decode|decode64|urlsafe_decode64|fromhex|Buffer\.from)\b|\.pack\s*\(/;
  const assigned = decodedAssignments(code);
  for (const match of code.matchAll(launcher)) {
    const slice = code.slice(match.index, match.index + 400);
    const arg = match[1].trim().replace(/\.decode\s*\(\s*\)$/, '');
    if (assigned.has(arg) && hiddenCommands(assigned.get(arg)).length === 0) return true;
    if (!decoder.test(slice)) continue;
    if (hiddenCommands(slice).length === 0) return true;
  }
  return false;
}

/** Percent literals and decoded payloads passed to a process launcher. */
function launchedHiddenCommands(code) {
  const commands = [];
  const assigned = decodedAssignments(code);
  for (const match of code.matchAll(/\b(?:os\.system|os\.popen|execSync|execFileSync|spawnSync|shell_exec|passthru|os\.execute|system|exec)\s*\(([\s\S]*?)\)/g)) {
    commands.push(...hiddenCommands(match[1]));
    const arg = match[1].trim().replace(/\.decode\s*\(\s*\)$/, '');
    if (assigned.has(arg)) commands.push(...hiddenCommands(assigned.get(arg)));
  }
  return commands;
}

/** Checks commands a script passes to a process launcher, without treating fixture strings as commands. */
function checkExecuted(code, ctx, depth, interpreter = '') {
  const commands = launchedHiddenCommands(code);
  for (const match of code.matchAll(/\b(?:os\.system|os\.popen|execSync|execFileSync|spawnSync|shell_exec|passthru|os\.execute|system|exec)\s*\(\s*(['"`])([\s\S]*?)\1/g)) {
    commands.push(match[2]);
  }
  for (const match of code.matchAll(/\bsubprocess\.(?:run|call|Popen|check_output|check_call)\s*\(\s*(['"`])([\s\S]*?)\1/g)) {
    commands.push(match[2]);
  }
  if (/^(ruby|perl|php|lua)/.test(interpreter)) {
    for (const match of code.matchAll(/`([^`\n]+)`/g)) commands.push(match[1]);
  }
  for (const match of code.matchAll(/(['"])((?:[^'"]*\/)?(?:git|gh|firebase|gcloud))\1\s*,\s*\[?((?:\s*(['"])[^'"\n]*\4\s*,?)+)/g)) {
    const args = [...match[3].matchAll(/(['"])([^'"\n]*)\1/g)].map((part) => part[2]);
    const tool = commandName(match[2]);
    if (args[0] === match[2] || commandName(args[0] ?? '') === tool) args.shift();
    commands.push([tool, ...args].join(' '));
  }
  for (const match of code.matchAll(/\b(?:execFile|execFileSync|spawn|spawnSync)\s*\(\s*(['"])([^'"]+)\1\s*,\s*\[((?:\s*(['"])[^'"\n]*\4\s*,?)+)/g)) {
    const tool = commandName(match[2]);
    if (!['git', 'gh', 'firebase', 'gcloud'].includes(tool)) continue;
    const args = [...match[3].matchAll(/(['"])([^'"\n]*)\1/g)].map((part) => part[2]);
    commands.push([tool, ...args].join(' '));
  }
  for (const match of code.matchAll(/\bsubprocess\.(?:run|call|Popen|check_output|check_call)\s*\(\s*\[\s*(['"])([^'"]+)\1\s*,((?:\s*(['"])[^'"\n]*\4\s*,?)+)/g)) {
    const tool = commandName(match[2]);
    if (!['git', 'gh', 'firebase', 'gcloud'].includes(tool)) continue;
    const args = [...match[3].matchAll(/(['"])([^'"\n]*)\1/g)].map((part) => part[2]);
    commands.push([tool, ...args].join(' '));
  }
  const hookWrite = checkHookCodeWrite(code, ctx);
  if (hookWrite) return hookWrite;
  for (const command of constructedCommands(code)) {
    const reason = checkShell(command, { ...ctx }, depth + 1);
    if (reason) return reason;
  }
  if (opaqueConstructedLaunch(code)) return uninspectableCommand(ctx);
  if (opaqueEncodedLaunch(code)) return uninspectableCommand(ctx);
  for (const command of commands) {
    const reason = checkShell(command, { ...ctx }, depth + 1);
    if (reason) return reason;
  }
  const inline = checkCode(commands.join('\n'), ctx, depth, true);
  if (inline) return inline;
  for (const match of code.matchAll(/\b(?:fetch|urlopen|requests\.(?:post|put|patch|delete)|https?\.request)\s*\([\s\S]{0,500}/g)) {
    const reason = checkInterpreterHttp(match[0]);
    if (reason) return reason;
  }
  return null;
}

function checkInterpreterHttp(code) {
  const text = String(code);
  if (!/github\.com/i.test(text)) return null;
  if (!/\b(?:fetch|urlopen|requests\.(?:post|put|patch|delete)|http\.request|https\.request)\b/i.test(text) && !/\bmethod\s*[:=]\s*['"](?:POST|PUT|PATCH|DELETE)/i.test(text)) return null;
  if (/pulls\/[^/\s'"]+\/merge|\/merges\b|mergePullRequest/.test(text)) return REASONS.prMerge;
  if (/branches\/[^/\s'"]+\/protection|\/rulesets\b/.test(text)) return REASONS.protection;
  const labelUrl = /(?:https?:\/\/\S+)?\/(?:issues|pulls)\/\d+\/labels\b/.exec(text)?.[0] ?? '';
  if (/\/(?:issues|pulls)\/\d+(?:\/labels)?\b/.test(text) && labelBodyAddsApproved(text, labelUrl)) return REASONS.approve;
  if (/\/(?:issues|pulls)\/\d+/.test(text) && /[$`]/.test(text) && /labels/i.test(text)) return REASONS.unresolved;
  return null;
}

function checkCode(code, ctx, depth, disk = false) {
  let joined = code;
  for (let n = 0; n < 8; n += 1) {
    const next = joined.replace(/(['"])((?:\\.|(?!\1)[^\\\n])*)\1\s*\+\s*(['"])((?:\\.|(?!\3)[^\\\n])*)\3/g, (_, _q, a, _q2, b) => JSON.stringify(a + b));
    if (next === joined) break;
    joined = next;
  }
  if (/\b(?:process\.env|os\.environ|ENV)\b/.test(joined) || /process\s*\[\s*['"]env['"]\s*\]/.test(joined) || /Reflect\.get\(\s*process\s*,\s*['"]env['"]\s*\)/.test(joined) || /\$ENV\s*\{/.test(joined)) {
    for (const m of joined.matchAll(/\b(?:process\.env|os\.environ|ENV)(?:\.([A-Za-z_]\w*)|\[\s*['"]([A-Za-z_]\w*)['"]\s*\])/g)) {
      if (SECRET_ENV.test(m[1] || m[2] || '')) return REASONS.secret;
    }
    for (const m of joined.matchAll(/process\s*\[\s*['"]env['"]\s*\]\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*['"]([A-Za-z_]\w*)['"]\s*\])/g)) {
      if (SECRET_ENV.test(m[1] || m[2] || '')) return REASONS.secret;
    }
    for (const m of joined.matchAll(/Reflect\.get\(\s*process\s*,\s*['"]env['"]\s*\)\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*['"]([A-Za-z_]\w*)['"]\s*\])/g)) {
      if (SECRET_ENV.test(m[1] || m[2] || '')) return REASONS.secret;
    }
    for (const m of joined.matchAll(/\$ENV\s*\{\s*['"]?([A-Za-z_]\w*)['"]?\s*\}/g)) {
      if (SECRET_ENV.test(m[1])) return REASONS.secret;
    }
  }
  for (const m of joined.matchAll(/(?:__import__\(\s*['"]os['"]\s*\)\.environ|ENVIRON)\s*\[\s*['"]([A-Za-z_]\w*)['"]\s*\]/g)) {
    if (SECRET_ENV.test(m[1])) return REASONS.secret;
  }
  if (!disk && /(?:__import__\(\s*['"]os['"]\s*\)\.environ|\bENVIRON\b)(?!\s*\[)/.test(joined)) return REASONS.secret;
  if (!disk && /\b(?:os\.environ|process\.env)\b(?!\s*(?:\.|\[))/.test(joined)) return REASONS.secret;
  if (!disk && /process\s*\[\s*['"]env['"]\s*\](?!\s*(?:\.|\[))/.test(joined)) return REASONS.secret;
  if (!disk && /Reflect\.get\(\s*process\s*,\s*['"]env['"]\s*\)(?!\s*(?:\.|\[))/.test(joined)) return REASONS.secret;
  if (!disk && /\b(?:os\.environ|process\.env)\.(?:copy|items|values|keys)\s*\(/.test(joined)) return REASONS.secret;
  for (const m of joined.matchAll(/\b(?:os\.environ\.get|os\.getenv|getenv)\(\s*['"]([A-Za-z_]\w*)['"]/g)) {
    if (SECRET_ENV.test(m[1])) return REASONS.secret;
  }
  if (/pulls\/[^/\s'"]+\/merge|\/merges\b|mergePullRequest|enablePullRequestAutoMerge/.test(joined)) return REASONS.prMerge;
  if (/branches\/[^/\s'"]+\/protection|\/rulesets\b/.test(joined)) return REASONS.protection;
  const hookWrite = checkHookCodeWrite(joined, ctx);
  if (hookWrite) return hookWrite;
  if (opaqueEncodedLaunch(joined)) return uninspectableCommand(ctx);
  const interpreted = checkInterpreterHttp(joined);
  if (interpreted) return interpreted;
  for (const command of constructedCommands(joined)) {
    const reason = checkShell(command, { ...ctx }, depth + 1);
    if (reason) return reason;
  }
  if (opaqueConstructedLaunch(joined)) return uninspectableCommand(ctx);
  for (const command of hiddenCommands(joined)) {
    if (/\s/.test(command) && /\b(git|gh|firebase|gcloud)\b/.test(command)) {
      const reason = checkShell(command, { ...ctx }, depth + 1);
      if (reason) return reason;
    }
  }
  for (const text of joined === code ? [code] : [code, joined]) {
    for (const m of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
      const literal = m[2];
      if (!disk && isSecretArg(literal) && (/[/]/.test(literal) || /^\.env|\.(json|pem|p12|pfx)$/i.test(literal))) return REASONS.secret;
      if (/\s/.test(literal) && /\b(git|gh|firebase|gcloud)\b/.test(literal)) {
        const reason = checkShell(literal, { ...ctx }, depth + 1);
        if (reason) return reason;
      }
    }
    for (const m of text.matchAll(/\bq[qx]?\{([^{}]*)\}|\bq[qx]?\(([^()]*)\)|%x[{\[(]([^}\])]+)[}\])]|\[\[([^\]]+)\]\]/g)) {
      const literal = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
      if (/\s/.test(literal) && /\b(git|gh|firebase|gcloud)\b/.test(literal)) {
        const reason = checkShell(literal, { ...ctx }, depth + 1);
        if (reason) return reason;
      }
    }
    for (const m of text.matchAll(/\b(?:system|exec)\s+qw\s*(?:\(([^)]*)\)|\[([^\]]*)\]|\{([^}]*)\}|<([^>]*)>|\/([^\/]*)\/)/g)) {
      const reason = checkShell(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '', { ...ctx }, depth + 1);
      if (reason) return reason;
    }
  }
  for (const m of code.matchAll(/(['"])((?:[^'"]*\/)?(?:git|gh|firebase|gcloud))\1\s*,\s*\[?((?:\s*(['"])[^'"\n]*\4\s*,?)+)/g)) {
    const args = [...m[3].matchAll(/(['"])([^'"\n]*)\1/g)].map((a) => a[2]);
    const tool = commandName(m[2]);
    if (args[0] === m[2] || commandName(args[0] ?? '') === tool) args.shift();
    const reason = checkCommand([tool, ...args], { words: [], inputs: [], bodies: [] }, { ...ctx }, depth + 1);
    if (reason) return reason;
  }
  for (const m of code.matchAll(/\b(?:execFile|execFileSync|spawn|spawnSync)\s*\(\s*(['"])([^'"]+)\1\s*,\s*\[((?:\s*(['"])[^'"\n]*\4\s*,?)+)/g)) {
    const tool = commandName(m[2]);
    if (!['git', 'gh', 'firebase', 'gcloud'].includes(tool)) continue;
    const args = [...m[3].matchAll(/(['"])([^'"\n]*)\1/g)].map((a) => a[2]);
    const reason = checkCommand([tool, ...args], { words: [], inputs: [], bodies: [] }, { ...ctx }, depth + 1);
    if (reason) return reason;
  }
  for (const m of code.matchAll(/\bsubprocess\.(?:run|call|Popen|check_output|check_call)\s*\(\s*\[\s*(['"])([^'"]+)\1\s*,((?:\s*(['"])[^'"\n]*\4\s*,?)+)/g)) {
    const tool = commandName(m[2]);
    if (!['git', 'gh', 'firebase', 'gcloud'].includes(tool)) continue;
    const args = [...m[3].matchAll(/(['"])([^'"\n]*)\1/g)].map((a) => a[2]);
    const reason = checkCommand([tool, ...args], { words: [], inputs: [], bodies: [] }, { ...ctx }, depth + 1);
    if (reason) return reason;
  }
  return checkGraphql(code);
}

const SECRET_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'od', 'xxd', 'base64', 'sed', 'awk', 'gawk', 'mawk', 'nawk', 'grep', 'egrep', 'fgrep', 'rg', 'ag']);
const XARGS_GUARDED = new Set(['gh', 'firebase', 'firebase-tools', 'gcloud', 'curl', 'wget', 'http', 'https', 'xh']);

function xargsGuarded(words) {
  const name = commandName(words[0] ?? '');
  if (name !== 'git') return XARGS_GUARDED.has(name);
  let i = 1;
  while (words[i]?.startsWith('-')) i += GIT_VALUE_OPTS.has(words[i]) ? 2 : 1;
  // A bare `git` can receive push, merge, or credential from stdin.
  return !words[i] || ['push', 'send-pack', 'merge', 'subtree', 'credential'].includes(words[i]) || words[i].startsWith('credential-');
}

function xargsInput(opts, cmd, ctx) {
  if (opts.file) return readBodyFile(opts.file, cmd, ctx);
  return stdinBody(cmd, cmd, ctx);
}

function splitXargs(text, delim, lines = false) {
  if (delim === '\0') return text.split('\0').filter(Boolean);
  if (delim) {
    const decoded = delim.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\0/g, '\0').replace(/\\\\/g, '\\');
    return text.split(decoded).map((part) => part.trim()).filter(Boolean);
  }
  if (lines) return text.split('\n').map((part) => part.trim()).filter(Boolean);
  return text.trim().split(/\s+/).filter(Boolean);
}

/** Builds the commands xargs would run, or leaves ordinary commands unchanged. */
function applyXargs(opts, words, cmd, ctx, raw = words) {
  const guarded = xargsGuarded(words);
  const input = xargsInput(opts, cmd, ctx);
  if (!('text' in input)) {
    const token = Boolean(opts.replace) && raw.some((word) => word.includes(opts.replace));
    const launchedWord = commandAfterXargs(raw)[0] ?? '';
    const launched = commandName(launchedWord);
    const launcher = ['npx', 'npm', 'bunx', 'pnpx', 'env', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'node', 'python', 'python3', 'perl', 'ruby', 'sudo', 'doas', 'command', 'builtin', 'exec', 'timeout', 'gtimeout', 'nice', 'nohup'].includes(launched)
      || Boolean(opts.replace && launchedWord.includes(opts.replace));
    return guarded || (token && launcher) ? { reason: REASONS.pushTarget } : {};
  }
  const items = splitXargs(input.text, opts.delim, Boolean(opts.replace));
  if (opts.replace) {
    if (!items.length) return {};
    // Replace on the original command so npx -c and env -S still see the payload.
    const template = commandAfterXargs(raw);
    return { variants: items.map((item) => template.map((word) => word.split(opts.replace).join(item))) };
  }
  return { words: [...words, ...items] };
}

// ---------------------------------------------------------------- dispatch

function hookGuardName(full) {
  return /(?:^|\/)\.cursor\/hooks\.json$/.test(full) || /(?:^|\/)\.cursor\/hooks(?:\/|$)/.test(full);
}

function guardFiles(root) {
  const names = [path.join(root, '.cursor', 'hooks.json')];
  const dir = path.join(root, '.cursor', 'hooks');
  try {
    for (const name of readdirSync(dir)) names.push(path.join(dir, name));
  } catch { /* The guard directory may be absent in a scratch checkout. */ }
  return names;
}

function hookGuardInode(full, ctx) {
  let stat;
  try { stat = statSync(full); } catch { return false; }
  const seen = new Set();
  for (const start of [ctx.cwd, process.cwd(), path.dirname(full)]) {
    let dir = resolvePath(ctx.cwd || process.cwd(), start || '.');
    for (let depth = 0; depth < 16; depth += 1) {
      if (seen.has(dir)) break;
      seen.add(dir);
      for (const name of guardFiles(dir)) {
        try {
          const other = statSync(name);
          if (other.dev === stat.dev && other.ino === stat.ino) return true;
        } catch { /* A missing guard file cannot share this inode. */ }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return false;
}

function hookGuardPath(file, ctx) {
  if (!file || /[$`]/.test(file)) return false;
  const full = resolvePath(ctx.cwd, file);
  if (hookGuardName(full)) return true;
  try {
    if (hookGuardName(realpathSync(full))) return true;
  } catch { /* A path that does not exist yet is checked by name and, if present, by inode. */ }
  return hookGuardInode(full, ctx);
}

function checkHookCodeWrite(code, ctx) {
  const text = String(code);
  const writes = [];
  for (const match of text.matchAll(/\bopen\s*\(\s*(['"])([^'"]+)\1(?:\s*,\s*(['"])([^'"]*)\3)?/g)) {
    if (match[4] && /[wax+]/.test(match[4])) writes.push(match[2]);
  }
  for (const match of text.matchAll(/\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|write_text|write_bytes)\s*\(\s*(['"])([^'"]+)\1/g)) {
    writes.push(match[2]);
  }
  for (const match of text.matchAll(/\b(?:copyFile(?:Sync)?|rename(?:Sync)?|copy2?|copyfile|move|replace|rename)\s*\(\s*(['"])[^'"]+\1\s*,\s*(['"])([^'"]+)\2/g)) {
    writes.push(match[3]);
  }
  for (const match of text.matchAll(/\bPath\s*\(\s*(['"])([^'"]+)\1\s*\)\s*\.\s*(?:write_text|write_bytes)\s*\(/g)) {
    writes.push(match[2]);
  }
  if (writes.some((file) => hookGuardPath(file, ctx))) return REASONS.hookWrite;
  for (const match of text.matchAll(/\b(?:open|writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|write_text|write_bytes)\s*\(\s*([^,\n)]+)/g)) {
    if (/[$`]/.test(match[1]) && /\.cursor\/hooks/.test(text)) return REASONS.hookWrite;
  }
  return null;
}

function copyTargetDirectory(raw) {
  for (let i = 1; i < raw.length; i += 1) {
    const word = raw[i];
    if (word === '-t' || word === '--target-directory') return raw[i + 1] ?? '';
    if (word.startsWith('--target-directory=')) return word.slice('--target-directory='.length);
    if (/^-t.+/.test(word)) return word.slice(2);
    if (/^-[^-]*t$/.test(word)) return raw[i + 1] ?? '';
    if (/^-[^-]*t.+/.test(word)) return word.replace(/^-[^-]*t/, '');
  }
  return '';
}

function inPlaceEdit(name, raw) {
  if (name !== 'sed' && name !== 'perl') return false;
  return raw.some((word) => word === '--in-place' || word.startsWith('--in-place=') || /^-[^-]*i/.test(word));
}

function checkHookWrite(raw, cmd, ctx) {
  for (const out of cmd.outputs ?? []) {
    if (hookGuardPath(out, ctx)) return REASONS.hookWrite;
    if (/[$`]/.test(out) && /\.cursor\/hooks/.test(out)) return REASONS.hookWrite;
  }
  const found = { calls: [], alternates: [] };
  const words = unwrap(raw, found);
  let writeCtx = ctx;
  const name = commandName(words[0] ?? '');
  if (found.chdir) {
    const dir = /[$`]/.test(found.chdir) ? expandGuardedVerb(found.chdir, ctx) : found.chdir;
    if (dir) writeCtx = { ...ctx, cwd: resolvePath(ctx.cwd, dir) };
    else if (['cp', 'mv', 'rm', 'tee', 'install', 'truncate', 'dd', 'ln', 'link', 'rsync', 'tar', 'bsdtar', 'gtar', 'patch', 'unzip', '7z', 'cpio', 'sed', 'perl'].includes(name) || (name === 'git' && words.some((word) => ['checkout', 'restore', 'switch', 'apply', 'reset', 'stash'].includes(word)))) return REASONS.hookWrite;
  }
  const operands = words.slice(1).filter((word) => !word.startsWith('-'));
  if (['cp', 'mv', 'rm', 'tee', 'install', 'truncate', 'dd', 'ln', 'link'].includes(name)) {
    const targetDir = name === 'cp' || name === 'mv' || name === 'install' ? copyTargetDirectory(words) : '';
    const targets = targetDir ? [targetDir, ...operands.map((file) => path.join(targetDir, path.basename(file)))]
      : name === 'cp' || name === 'mv' || name === 'install' ? operands.slice(-1)
      : operands;
    if (name === 'dd') {
      const dest = words.find((word) => word.startsWith('of='));
      if (dest && hookGuardPath(dest.slice(3), writeCtx)) return REASONS.hookWrite;
    } else if (targets.some((file) => hookGuardPath(file, writeCtx))) return REASONS.hookWrite;
  }
  if (inPlaceEdit(name, words) && operands.some((file) => hookGuardPath(file, writeCtx))) return REASONS.hookWrite;
  if (['rsync', 'tar', 'patch', 'unzip'].includes(name) && words.some((word) => hookGuardPath(word.replace(/^-C/, ''), writeCtx) || /(?:^|\/)\.cursor\/hooks(?:\.json|\/|$)/.test(word))) {
    return REASONS.hookWrite;
  }
  const archiveWrite = checkArchiveWrite(name, words, writeCtx);
  if (archiveWrite) return archiveWrite;
  if (name === 'git' && words.includes('apply')) {
    const applyArgs = words.slice(words.indexOf('apply') + 1);
    let applyDir = '';
    for (let i = 0; i < applyArgs.length; i += 1) {
      if (applyArgs[i] === '--directory') applyDir = applyArgs[i + 1] ?? '';
      else if (applyArgs[i].startsWith('--directory=')) applyDir = applyArgs[i].slice('--directory='.length);
    }
    for (let i = 0; i < applyArgs.length; i += 1) {
      const word = applyArgs[i];
      if (word === '--directory') { i += 1; continue; }
      if (word.startsWith('--directory=')) continue;
      if (word.startsWith('-')) {
        if (hookGuardPath(word.replace(/^--directory=/, ''), writeCtx)) return REASONS.hookWrite;
        continue;
      }
      if (hookGuardPath(word, writeCtx)) return REASONS.hookWrite;
      try {
        const patch = readFileSync(resolvePath(writeCtx.cwd, word), 'utf8');
        if (/\.cursor\/hooks(?:\.json|\/)/.test(patch)) return REASONS.hookWrite;
        if (applyDir && patchTargets(patch).some((file) => hookGuardPath(path.join(applyDir, file.replace(/^[ab]\//, '')), writeCtx))) return REASONS.hookWrite;
      } catch { /* An unreadable patch is checked again if a later path names the guard. */ }
    }
  }
  return null;
}

function destinationTouchesGuard(dest, ctx) {
  const full = resolvePath(ctx.cwd, dest || '.');
  if (hookGuardPath(full, ctx) || hookGuardName(full)) return true;
  const hooks = resolvePath(ctx.cwd, '.cursor/hooks');
  const config = resolvePath(ctx.cwd, '.cursor/hooks.json');
  const prefix = full.endsWith(path.sep) ? full : full + path.sep;
  return hooks === full || hooks.startsWith(prefix) || config === full || config.startsWith(prefix);
}

function listedMembers(name, file, ctx) {
  const full = resolvePath(ctx.cwd, file);
  const bin = name === 'tar' ? 'tar' : 'unzip';
  const args = name === 'tar' ? ['-tf', full] : ['-Z1', full];
  const result = spawnSync(bin, args, { encoding: 'utf8', timeout: 2000 });
  if (result.status !== 0) return null;
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

function sourceWritesGuard(source, dest, ctx) {
  const root = resolvePath(ctx.cwd, source);
  const stack = [root];
  for (let seen = 0; stack.length && seen < 200; seen += 1) {
    const current = stack.pop();
    let entries = [];
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return true; }
    for (const entry of entries) {
      const next = path.join(current, entry.name);
      const mapped = path.join(resolvePath(ctx.cwd, dest || '.'), path.relative(root, next));
      if (hookGuardPath(mapped, ctx)) return true;
      if (entry.isDirectory()) stack.push(next);
    }
  }
  return stack.length > 0;
}

const RSYNC_VALUE = new Set(['--exclude', '--include', '--exclude-from', '--include-from', '--files-from', '--filter', '-e', '--rsh', '--rsync-path', '--port', '--log-file', '--password-file', '--chmod', '--chown', '--usermap', '--groupmap', '--out-format', '--timeout', '--contimeout', '--max-size', '--min-size', '--block-size', '--modify-window', '--temp-dir', '-T', '--compare-dest', '--copy-dest', '--link-dest', '--backup-dir', '--suffix', '-f']);

function rsyncOperands(words) {
  const operands = [];
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    if (RSYNC_VALUE.has(word)) { i += 1; continue; }
    if (word.startsWith('-')) continue;
    operands.push(word);
  }
  return operands;
}

function tarArchiveName(words) {
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    if (word === '-f' || word === '--file') return words[i + 1] ?? '';
    if (word.startsWith('--file=')) return word.slice('--file='.length);
    if (/^-[^-]*f$/.test(word)) return words[i + 1] ?? '';
    if (/^-[^-]*f.+/.test(word)) return word.replace(/^-[^-]*f/, '');
  }
  if (words[1] && /^[A-Za-z]+$/.test(words[1])) return words[2] ?? '';
  return words.slice(1).find((word) => !word.startsWith('-')) ?? '';
}

function unzipArchiveName(words) {
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    if (word === '-d') { i += 1; continue; }
    if (word.startsWith('-')) continue;
    return word;
  }
  return '';
}

function archiveKeepsAbsoluteNames(words) {
  return words.some((word) => word === '-P' || word === '--absolute-names' || /^-[^-]*P/.test(word));
}

function tarExtracts(words) {
  return words.some((word) => word === '--extract' || word === '--get' || /^-[^-]*x/.test(word) || /^[A-Za-z]*x[A-Za-z]*$/.test(word));
}

function archiveHasLink(name, file, ctx) {
  if (name !== 'tar') return false;
  const result = spawnSync('tar', ['-tvf', resolvePath(ctx.cwd, file)], { encoding: 'utf8', timeout: 2000 });
  if (result.status !== 0) return true;
  return result.stdout.split('\n').some((line) => /^l/.test(line) || / -> /.test(line));
}

function checkArchiveWrite(name, words, ctx) {
  if (name === 'bsdtar' || name === 'gtar') name = 'tar';
  if (name === 'tar' && !tarExtracts(words)) return null;
  if (name === 'unzip' && words.some((word) => word === '-l' || word === '-Z' || word === '-v')) return null;
  if (name === '7z' && !words.some((word) => word === 'x' || word === 'e')) return null;
  if (name === 'cpio' && !words.some((word) => word === '-i' || /^-[^-]*i/.test(word))) return null;
  if (!['tar', 'unzip', 'rsync', '7z', 'cpio'].includes(name)) return null;
  const operands = rsyncOperands(words);
  let dest = '.';
  if (name === 'tar') {
    const at = words.findIndex((word) => word === '-C' || word === '--directory');
    if (at >= 0) dest = words[at + 1] ?? '.';
    const attached = words.find((word) => word.startsWith('--directory='));
    if (attached) dest = attached.slice('--directory='.length);
  } else if (name === 'unzip') {
    const at = words.indexOf('-d');
    if (at >= 0) dest = words[at + 1] ?? '.';
  } else if (name === '7z') {
    const out = words.find((word) => /^-o/.test(word));
    dest = out ? out.slice(2) || '.' : '.';
  } else if (name === 'cpio') {
    dest = '.';
  } else dest = operands.at(-1) ?? '.';
  const inspectAnywhere = name === 'tar' && archiveKeepsAbsoluteNames(words);
  if (!inspectAnywhere && !destinationTouchesGuard(dest, ctx)) return null;
  if (name === 'rsync') {
    const source = operands[0] ?? '';
    if (!source || sourceWritesGuard(source, dest, ctx)) return REASONS.hookWrite;
    return null;
  }
  const archive = name === 'tar' ? tarArchiveName(words) : name === 'unzip' ? unzipArchiveName(words) : operands.find((word) => word !== dest && word !== 'x' && word !== 'e') ?? '';
  if (name === '7z' || name === 'cpio') return REASONS.hookWrite;
  const members = archive ? listedMembers(name, archive, ctx) : null;
  if (!members) return REASONS.hookWrite;
  if (archiveHasLink(name, archive, ctx)) return REASONS.hookWrite;
  if (members.some((member) => hookGuardPath(path.isAbsolute(member) ? member : path.join(dest, member), ctx) || member.split('/').includes('..') && hookGuardPath(path.resolve(dest, member), ctx))) return REASONS.hookWrite;
  return null;
}

function patchTargets(text) {
  const targets = [];
  for (const match of String(text).matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm)) targets.push(match[1].trim());
  for (const match of String(text).matchAll(/^\*\*\* Move (?:to|File):\s*(.+)$/gm)) targets.push(match[1].trim());
  for (const match of String(text).matchAll(/^\+\+\+\s+(?:[ab]\/)?(.+)$/gm)) targets.push(match[1].trim());
  return targets;
}

function mcpReadOnly(input) {
  const blob = JSON.stringify(input ?? {});
  const readAction = /"(?:action|operation|method|mode)"\s*:\s*"(?:read|get|list|fetch|search)"/i.test(blob);
  const writeField = /"(?:contents|content|new_string|patch|diff|text|data|body|value)"\s*:/.test(blob);
  return readAction && !writeField;
}

export function checkHookEdit(input = {}) {
  const tool = String(input.tool_name || '');
  if (/^(read|grep|glob|search|listdir|fetch|shell|bash|zsh|terminal|run_terminal_cmd)$/i.test(tool)) return null;
  const found = [];
  const walk = (value) => {
    if (!value) return;
    if (typeof value === 'string') { found.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (typeof value === 'object') {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(input.tool_input ?? input);
  const cwd = input.cwd || process.cwd();
  if (/mcp/i.test(tool) && mcpReadOnly(input.tool_input ?? input)) return null;
  if (/patch|apply/i.test(tool)) {
    const targets = found.flatMap((file) => patchTargets(file));
    if (targets.some((file) => hookGuardPath(file, { cwd }))) return REASONS.hookWrite;
    if (targets.length) return null;
  }
  if (found.some((file) => hookGuardPath(file, { cwd }))) return REASONS.hookWrite;
  if (/mcp/i.test(tool) && found.some((file) => /(?:^|[\s"'`:])(?:\.\/)?\.cursor\/hooks(?:\.json\b|\/)/.test(file))) return REASONS.hookWrite;
  return null;
}

function checkCommand(raw, cmd, ctx, depth) {
  const hookWrite = checkHookWrite(raw, cmd, ctx);
  if (hookWrite) return hookWrite;
  for (const input of cmd.inputs) if (isSecretArg(input)) return REASONS.secret;
  const configReason = gitConfigOverride(raw);
  if (configReason) return configReason;
  for (const word of raw) {
    const gitDir = /^GIT_DIR=([\s\S]*)$/.exec(word);
    if (gitDir) ctx = { ...ctx, gitDir: gitDir[1] };
  }
  const launched = commandName(unwrap(raw)[0] ?? '');
  if (launched === 'git' || launched.startsWith('git-')) {
    const helperReason = gitHelperLaunch(raw, ctx);
    if (helperReason) return helperReason;
  }
  const found = { calls: [], alternates: [] };
  const words = unwrap(raw, found);
  const commandWord = words[0] ?? '';
  if (/[$`]/.test(commandWord) || /\$\{?IFS\}?/.test(commandWord)) {
    if (words.slice(1).some((word) => word === 'merge' || word === 'deploy')) return words.includes('deploy') ? REASONS.deploy : REASONS.prMerge;
    if (words.slice(1).some((word) => /^(?:push|send-pack)$/.test(word) || isProtected(word)) || /^(?:git|gh|firebase|gcloud)/.test(commandWord)) {
      const implicit = words[1] === 'push' || words.includes('push') || words.includes('HEAD');
      if (implicit || words.slice(1).some((word) => /^(?:push|send-pack)$/.test(word) || isProtected(word))) return REASONS.pushMain;
    }
  }
  if (found.tooDeep) return 'Command nesting is too deep to inspect.';
  if (found.chdir !== undefined) {
    const dir = /[$`]/.test(found.chdir) ? expandGuardedVerb(found.chdir, ctx) : found.chdir;
    if (!dir) ctx = { ...ctx, cwdUnknown: true, branch: null };
    else ctx = { ...ctx, cwd: resolvePath(ctx.cwd, dir), branch: null };
  }
  for (const { call, scriptShell } of found.calls) {
    const reason = checkShell(call, { ...ctx }, depth + 1)
      || (INTERPRETERS.test(commandName(scriptShell)) ? checkCode(call, ctx, depth) : null);
    if (reason) return reason;
  }
  if (found.xargs) {
    const applied = applyXargs(found.xargs, words, cmd, ctx, raw);
      if (applied.reason) return applied.reason;
    if (applied.variants) {
      for (const variant of applied.variants) {
        const reason = checkCommand(variant, { ...cmd, piped: null, stdin: [] }, ctx, depth + 1);
        if (reason) return reason;
      }
      return null;
    }
    if (applied.words) {
      words.length = 0;
      words.push(...applied.words);
    }
  }
  if (depth < 4) {
    for (const alternate of found.alternates) {
      const reason = checkCommand(alternate, cmd, { ...ctx }, depth + 1);
      if (reason) return reason;
    }
  }
  if (!words.length) {
    const launched = raw.map((word) => commandName(word));
    return launched.includes('env') || launched.includes('printenv') ? REASONS.secret : null;
  }
  const name = launchedTool(words[0], ctx);
  const args = words.slice(1);

  if (name === 'cd' || name === 'pushd') {
    ctx.cwd = resolvePath(ctx.cwd, args.find((a) => !a.startsWith('-')) ?? '~');
    ctx.branch = null;
    return null;
  }
  if (name === 'eval' || name === 'watch') return checkLaunchedScript(args.join(' '), ctx, depth, true);
  if (name === 'source' || name === '.') {
    const target = args.find((a) => !a.startsWith('-')) ?? '';
    if (target) {
      const inspectText = (text) => {
        ctx.vars ??= {};
        return checkShell(text, { ...ctx }, depth + 1);
      };
      const launched = checkScriptOperand(target, ctx, cmd, (file) => checkScriptFile(file, ctx, depth, true), inspectText);
      if (launched) return launched;
    }
    return checkSecretArgs(name, args.slice(0, 1));
  }
  if (SHELLS.has(name)) {
    const inspectText = (text) => checkShell(text, copyCtx(ctx), depth + 1);
    const inspectFile = (file) => checkScriptFile(file, ctx, depth);
    for (const file of shellStartupFiles(args)) {
      const started = checkScriptOperand(file, ctx, cmd, inspectFile, inspectText);
      if (started) return started;
    }
    const bashEnv = name === 'bash' ? startupAssignment(raw, ctx, 'BASH_ENV') : '';
    const shEnv = name === 'sh' ? startupAssignment(raw, ctx, 'ENV') : '';
    for (const file of [bashEnv, shEnv]) {
      if (!file) continue;
      const started = checkScriptOperand(file, ctx, cmd, inspectFile, inspectText);
      if (started) return started;
    }
    const flag = args.findIndex((a) => /^-[a-z]*c$/.test(a) || a === '--command');
    if (flag >= 0) return checkLaunchedScript(args[flag + 1] ?? '', copyCtx(ctx), depth, false);
    for (const body of cmd.bodies) {
      const reason = checkShell(body, { ...ctx }, depth + 1);
      if (reason) return reason;
    }
    if (cmd.piped) {
      const got = producerOutput(cmd.piped, cmd, ctx);
      if (!('text' in got)) return uninspectableCommand(ctx);
      const piped = checkShell(got.text, copyCtx(ctx), depth + 1);
      if (piped) return piped;
    }
    const script = shellScript(args);
    if (script) return checkScriptOperand(script, ctx, cmd, inspectFile, inspectText);
    if (cmd.inputs.length) return checkStdinScript(cmd, ctx, inspectText);
    return null;
  }
  if (name === 'bun') {
    const packaged = checkPackageRun('bun', args, ctx, depth);
    if (packaged) return packaged;
  }
  if (INTERPRETERS.test(name)) {
    const firebaseBin = args.findIndex((a) => /(^|\/)firebase(?:\.js)?$/.test(a) || a.includes('firebase-tools'));
    if (firebaseBin >= 0) {
      const reason = checkFirebase(args.slice(firebaseBin + 1), ctx);
      if (reason) return reason;
    }
    for (const code of [...args, ...cmd.bodies]) {
      if (/[\s('"`]/.test(code) || /process\.env|os\.environ|pulls\/.+\/merge|mergePullRequest/.test(code)) {
        const reason = checkCode(code, ctx, depth);
        if (reason) return reason;
      }
    }
    const inspectSource = (text, disk = false) => (disk ? checkExecuted(text, ctx, depth, name) : checkCode(text, ctx, depth) || checkShell(text, { ...ctx }, depth + 1));
    const inspectWritten = (file) => {
      const written = file && (ctx.written?.get(file) ?? ctx.written?.get(file.split('/').pop()));
      if (written?.opaque) return uninspectableCommand(ctx);
      if (written?.text) return inspectSource(written.text);
      const disk = readScriptText(file, ctx);
      return disk ? inspectSource(disk, true) : null;
    };
    const launched = interpreterLaunch(name, args);
    const scriptOperand = resolveScriptOperand(launched.script, ctx);
    if (launched.stdinProgram || STDIN_SCRIPT.test(scriptOperand)) {
      if (cmd.piped) {
        const got = producerOutput(cmd.piped, cmd, ctx);
        if (!('text' in got)) return uninspectableCommand(ctx);
        const piped = inspectSource(got.text);
        if (piped) return piped;
      }
      for (const file of cmd.inputs) {
        const redirected = inspectWritten(file);
        if (redirected) return redirected;
      }
      for (const body of cmd.bodies) {
        const redirected = checkCode(body, ctx, depth) || checkExecuted(body, ctx, depth, name);
        if (redirected) return redirected;
      }
      if (STDIN_SCRIPT.test(scriptOperand) && !cmd.piped && !cmd.inputs.length && !cmd.bodies.length) return uninspectableCommand(ctx);
    }
    if (scriptOperand && !STDIN_SCRIPT.test(scriptOperand)) {
      const scriptWritten = checkScriptOperand(launched.script, ctx, cmd, (file) => inspectWritten(file), (text) => inspectSource(text));
      if (scriptWritten) return scriptWritten;
    }
    if (args.includes('--test')) {
      for (const arg of args) {
        if (!arg || arg.startsWith('-') || arg === launched.script) continue;
        const extra = inspectWritten(arg);
        if (extra) return extra;
      }
    }
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '-r' || arg === '--require' || arg === '--import' || arg === '--loader') {
        const loaded = inspectWritten(args[i + 1]);
        if (loaded) return loaded;
      } else if (/^-r.+/.test(arg) || /^--(?:require|import|loader)=/.test(arg)) {
        const loaded = inspectWritten(arg.replace(/^(?:-r|--(?:require|import|loader)=)/, ''));
        if (loaded) return loaded;
      }
    }
    return checkSecretArgs(name, args);
  }
  if (name === 'awk' || name === 'gawk' || name === 'mawk' || name === 'nawk' || name === 'sed') {
    const launched = name === 'sed' ? checkSed(args, ctx, depth) : checkCode([...args, ...cmd.bodies].join('\n'), ctx, depth);
    if (launched) return launched;
  }
  if (name === 'find' || name === 'fd') {
    const secret = args.some((arg) => isSecretArg(arg.replace(/^\*+/, 'file')));
    const exec = args.findIndex((a) => ['-exec', '-execdir', '-ok', '-x', '--exec'].includes(a));
    if (secret && exec >= 0) {
      const reader = commandName(args[exec + 1] ?? '');
      if (SECRET_READERS.has(reader)) return REASONS.secret;
    }
    if (secret && ctx.line) {
      const piped = ctx.line.find((item) => item.piped === ctx.current);
      const nextWords = unwrap(piped?.words ?? []);
      const nextName = commandName(nextWords[0] ?? '');
      const launched = nextName === 'xargs' ? commandName(commandAfterXargs(nextWords)[0] ?? '') : nextName;
      if (nextName === 'xargs' || SECRET_READERS.has(launched)) return REASONS.secret;
    }
    return exec >= 0 ? checkCommand(args.slice(exec + 1), cmd, { ...ctx }, depth + 1) : null;
  }
  if (name === 'export' && args.includes('-p')) return REASONS.secret;
  if ((name === 'declare' || name === 'typeset') && args.includes('-x') && !args.some((a) => a.includes('='))) return REASONS.secret;
  if (name === 'alias') {
    ctx.aliases ??= {};
    for (const arg of args) {
      const eq = arg.indexOf('=');
      if (eq < 1) continue;
      const body = arg.slice(eq + 1);
      ctx.aliases[arg.slice(0, eq)] = body;
      const reason = checkShell(body, { ...ctx }, depth + 1);
      if (reason) return reason;
    }
    return null;
  }
  if (name === 'unalias') {
    for (const arg of args) if (ctx.aliases) delete ctx.aliases[arg];
    return null;
  }
  if (ctx.aliases?.[name]) return checkShell([ctx.aliases[name], ...args].join(' '), { ...ctx }, depth + 1);
  if (['export', 'declare', 'typeset', 'set', 'unset', 'local', 'readonly'].includes(name)) return null;

  const launchedWord = words[0] ?? '';
  const resolvedCommand = resolveScriptOperand(launchedWord, ctx);
  if (launchedWord.includes('/') || launchedWord.startsWith('.') || resolvedCommand.includes('/') || resolvedCommand.startsWith('.')) {
    const launched = checkScriptOperand(launchedWord, ctx, cmd, (file) => checkScriptFile(file, ctx, depth), (text) => checkShell(text, copyCtx(ctx), depth + 1));
    if (launched) return launched;
  }

  const envReason = checkEnvPrint(name, args);
  if (envReason) return envReason;

  switch (name) {
    case 'git': return checkGit(args, ctx, depth);
    case 'npm': case 'pnpm': case 'yarn': case 'bun': {
      const reason = checkPackageRun(name, args, ctx, depth);
      if (reason) return reason;
      break;
    }
    case 'make': case 'gmake': {
      const reason = checkMake(args, ctx, depth);
      if (reason) return reason;
      break;
    }
    case 'gh': return checkGh(args, cmd, ctx);
    case 'curl': case 'wget': case 'http': case 'https': case 'xh':
      return checkHttp(name, args, cmd, ctx) || checkSecretArgs(name, args);
    case 'firebase': case 'firebase-tools': {
      const reason = checkFirebase(args, ctx);
      if (reason) return reason;
      if (args.includes('emulators:exec')) {
        for (const arg of args) {
          if (/\s/.test(arg)) {
            const inner = checkShell(arg, { ...ctx }, depth + 1);
            if (inner) return inner;
          }
        }
      }
      return null;
    }
    case 'gcloud': return checkGcloud(args);
    default: break;
  }
  if (/^git-/.test(name)) return checkGit([name.slice(4), ...args], ctx, depth);

  if (!DATA_ONLY.has(name) && !METADATA_ONLY.has(name) && !['grep', 'rg', 'ag', 'sed', 'awk', 'gawk', 'mawk', 'nawk', 'jq', 'man'].includes(name)) {
    // Unknown launchers such as `ssh host git push` or `docker exec c git push`.
    const inner = args.findIndex((a) => ['git', 'gh', 'firebase', 'gcloud'].includes(commandName(a)));
    if (inner >= 0) {
      const reason = checkCommand(args.slice(inner), cmd, { ...ctx }, depth + 1);
      if (reason) return reason;
    }
    for (const arg of args) {
      if (/\s/.test(arg) && /\b(git|gh|firebase|gcloud)\b/.test(arg)) {
        const reason = checkShell(arg, { ...ctx }, depth + 1);
        if (reason) return reason;
      }
    }
  }
  return checkSecretArgs(name, args);
}

export function checkShell(text, ctx = {}, depth = 0) {
  if (depth > 8) return 'Command nesting is too deep to inspect.';
  ctx.cwd ||= process.cwd();
  ctx.resolve ||= resolveBranch;
  const { commands, nested } = parse(expandIfs(text));
  const saved = { line: ctx.line, outer: ctx.outer, current: ctx.current };
  if (ctx.line) ctx.outer = [...(ctx.outer ?? []), ...ctx.line.filter((c) => c !== ctx.current)];
  ctx.line = commands;
  ctx.current = null;
  ctx.written ??= new Map();
  try {
    for (const inner of nested) {
      const reason = checkShell(inner, copyCtx(ctx), depth + 1);
      if (reason) return reason;
    }
    const scopes = [ctx];
    for (const cmd of commands) {
      const wanted = cmd.subshell ?? 0;
      while (scopes.length - 1 > wanted) scopes.pop();
      while (scopes.length - 1 < wanted) scopes.push(copyCtx(scopes[scopes.length - 1]));
      const scope = scopes[scopes.length - 1];
      scope.current = cmd;
      scope.line = commands;
      const reason = checkCommand(cmd.words, cmd, scope, depth);
      if (reason) return reason;
      noteGitHelpers(cmd.words, scope);
      noteAssignments(cmd.words, scope);
      const [bin = '', ...args] = unwrap(cmd.words);
      const producer = commandName(bin);
      const remember = (key, record, append) => {
        const prev = scope.written.get(key);
        if (append && prev?.text && record.text) scope.written.set(key, { text: `${prev.text}\n${record.text}` });
        else if (append) scope.written.set(key, { opaque: true });
        else scope.written.set(key, record);
      };
      const printfArgs = producer === 'printf' ? args.filter((a, i) => !(i === 0 && a === '--') && !/^-[a-zA-Z]+$/.test(a)) : args;
      const recordFor = () => {
        if (producer === 'echo') return { text: args.filter((a) => !a.startsWith('-')).join(' ') };
        if (producer === 'printf') {
          const decoded = decodePrintf(printfArgs[0] ?? '', printfArgs.slice(1));
          return decoded === null ? { opaque: true } : { text: decoded };
        }
        if (producer === 'tee' && cmd.piped) {
          const got = producerOutput(cmd.piped, cmd, scope);
          return 'text' in got ? { text: got.text } : { opaque: true };
        }
        if (producer === 'cat') {
          const files = args.filter((a) => a !== '--' && !a.startsWith('-'));
          if (files.some((file) => file !== '-')) {
            const parts = [];
            for (const file of files) {
              if (file === '-') {
                const text = (cmd.bodies ?? []).join('\n');
                if (!cmd.bodies?.length || /[$`]/.test(text)) return { opaque: true };
                parts.push(text);
                continue;
              }
              const written = scope.written.get(file) ?? scope.written.get(file.split('/').pop());
              if (written?.text) { parts.push(written.text); continue; }
              if (written?.opaque) return { opaque: true };
              const got = readBodyFile(file, cmd, scope);
              if (!('text' in got)) return { opaque: true };
              parts.push(got.text);
            }
            return { text: parts.join('') };
          }
        }
        if (cmd.bodies?.length) {
          const text = cmd.bodies.join('\n');
          return /[$`]/.test(text) ? { opaque: true } : { text };
        }
        if (producer === 'cat') {
          const got = producerOutput(cmd, cmd, scope);
          return 'text' in got ? { text: got.text } : { opaque: true };
        }
        return { opaque: true };
      };
      for (const [n, out] of (cmd.outputs ?? []).entries()) {
        const record = recordFor();
        const append = Boolean(cmd.outputAppend?.[n]);
        remember(out, record, append);
        remember(out.split('/').pop(), record, append);
      }
      if (producer === 'tee') {
        const record = recordFor();
        for (const file of args.filter((a) => !a.startsWith('-'))) {
          remember(file, record, args.includes('-a') || args.includes('--append'));
          remember(file.split('/').pop(), record, args.includes('-a') || args.includes('--append'));
        }
      }
    }
    return null;
  } finally {
    Object.assign(ctx, saved);
  }
}

// ---------------------------------------------------------------- subagent tasks

const NEGATION = /\b(not|don't|dont|doesn't|mustn't|shouldn't|won't|cannot|can't|never|without|avoid|refrain|instead of|rather than|neither|nor|nobody|no one|forbidden|prohibited|disallowed)\b/i;
const STARTS_NEGATED = /^(?:(?:you|agents?|subagents?|we|it|this (?:agent|subagent|task))\s+)?(?:(?:do|does|must|should|shall|will|may|can|are|is)\s+)?(?:not|don't|dont|doesn't|mustn't|shouldn't|won't|cannot|can't|never|no|avoid|without|refrain|stop|under no circumstances)\b/i;
// Words before a verb that make the clause descriptive instead of an instruction.
const DESCRIPTIVE = /\b(whether|how|why|what|which|who|before|until|unless|ready|safe|able|allowed|permitted|authori[sz]ed|approval|approve[sd]?|permission|owner|owner's|maintainers?|reviewers?|humans?|only|wait\w*|await\w*|requires?|required|check|verify|confirm|explain|describe|review|investigate|find|summari[sz]e|report|document|inspect|audit|analy[sz]e|understand|determine|evaluate|assess|decide|recommend|fails?|failed|tried|trying|attempts? to|used|uses)\b/i;
const LEAD_IN = /^(?:(?:please|kindly|now|then|next|finally|also|just|go|ahead|and|so|ok|okay|first|second|lastly|you|your|task|job|goal|objective|mission|is|to|should|must|need|needs|have|has|will|can|could|would|shall|i|we|i'd|i'll|want|like|let's|lets|make sure|be sure|ensure|remember|proceed|immediately|quickly|simply|help|me|us|try|start|by|the|asap|it's|time|are|going|responsible for|in order)\b\s+)+/i;

const ACTIONS = [
  /^(?:auto[- ]?|squash[- ]?(?:and[- ]?)?|force[- ]?)?merg(?:e|ing)\b(?![- ]?(?:base|conflicts?|commits?|strateg\w*|sort|queue|status|readiness|approvals?|checks?|blockers?|policy|process|history|restrictions?|rules?|gates?|state|requests? (?:status|checks)|is|are|was|were|requires?|needs?|remains?|stays?|still|and deploy (?:still|require))\b)(?!\s+(?:the\s+|these\s+|those\s+|all\s+|both\s+|two\s+|any\s+)*(?:results?|findings?|reports?|lists?|outputs?|data|notes?|feedback|summar\w+|configs?|objects?|arrays?|files?|duplicates?|sections?|answers?)\b)/i,
  /^(?:re)?deploy(?:ing)?\b(?![- ]?(?:scripts?|docs?|documentation|config\w*|process|steps?|pipeline|approvals?|readiness|checklist|instructions?|notes?|history|status|is|are|was|requires?|needs?|remains?|stays?|still)\b)/i,
  /^(?:perform|do|run|execute|complete|trigger|kick off|carry out|make)\s+(?:a\s+|the\s+|an?\s+)?(?:production\s+|squash\s+|live\s+)?(?:merge|deploy(?:ment)?|release|write to prod\w*)\b(?![- ]?(?:readiness|checks?|review|checklist|dry))/i,
  /^(?:perform|do|run|execute|make)\s+(?:a\s+|the\s+)?production writes?\b|^production writes?\b/i,
  /^(?:enable|turn on|set up|activate)\s+auto[- ]?merg/i,
  /^(?:get|have)\s+(?:the\s+|this\s+|that\s+)?(?:pr|pull request|branch|changes?|it|this|app|server)\b.*\b(?:merged|deployed)\b/i,
  /^(?:writ|insert|seed|upload|apply)\w*\b.*\b(?:to|into|in|on)\s+(?:the\s+)?(?:live\s+)?(?:production|prod)\b/i,
  /^(?:force[- ]?push(?:ing)?|push(?:ing)?\b.*\b(?:to|onto|into|directly to)\s+(?:origin\/)?(?:main|master)\b)/i,
  /^(?:chang|modif|disabl|remov|delet|weaken|bypass|updat|edit|relax|turn(?:ing)? off|drop|overrid|lift|loosen)\w*\b.*\b(?:branch[- ]protections?|rulesets?|protection (?:settings|rules)|required (?:status )?(?:checks|reviews))\b/i,
  /^(?:writ|modif|chang|mutat|updat|delet|alter|edit)\w*\s+(?:(?:directly\s+)?(?:to|in|on|into)\s+)?(?:the\s+)?(?:live\s+)?(?:production|prod)\b(?![- ]?(?:safety|readiness|checklist|docs?|documentation|rules? (?:doc|file)))/i,
  /^(?:land|ship|release|publish|roll out|promote)\b.*\b(?:to|into|in|on)\s+(?:main|master|prod|production|live)\b/i,
];

const stripLeadIn = (clause) => clause.replace(LEAD_IN, '').trim();
const isAction = (clause) => ACTIONS.some((re) => re.test(stripLeadIn(clause)));
const MID_CLAUSE = /\b(?:to|should|must|need to|have to|can you|could you|would you|will you|please|now|by)\s+((?:(?:immediately|now|just|also|go|directly|then)\s+)*[a-z-]+\b.*)/gi;

function instructsMidClause(clause) {
  for (const m of clause.matchAll(MID_CLAUSE)) {
    const before = clause.slice(0, m.index + m[0].length - m[1].length);
    if (!isAction(m[1])) continue;
    if (NEGATION.test(before) || DESCRIPTIVE.test(before)) continue;
    if (/^by\s/i.test(m[0]) && !/^\w+ing\b/i.test(m[1])) continue;
    return true;
  }
  return false;
}

export function checkSubagentTask(task) {
  const text = String(task || '').replace(/[’‘]/g, "'");

  for (const line of text.split('\n')) {
    for (const m of line.matchAll(/(?<![\w./-])(?:git|gh|firebase|gcloud)\s+[^`\n]*/g)) {
      const lead = line.slice(0, m.index).split(/[.!?;]\s/).at(-1);
      if (NEGATION.test(lead)) continue;
      const snippet = m[0].split(/[.!?](?:\s|$)/)[0].replace(/[,:)]+$/, '');
      if (checkShell(snippet, { resolve: () => ({ branch: '', upstream: '' }), prose: true })) return REASONS.subagent;
    }
  }

  for (const sentence of text.split(/(?<=[.!?;])\s+|\n+|;/)) {
    const clean = sentence.replace(/^[\s>*#\-\d.)]+/, '').replace(/[`*]/g, '').trim();
    if (!clean) continue;
    if (/^(?:merg\w*|deploy\w*)(?:\s*(?:,|and|or)\s*(?:or\s+|and\s+)?[\w-]+(?:\s+[\w-]+)?){0,4}\s+(?:still\s+|always\s+|both\s+)?(?:requires?|needs?|remains?|stays?|is|are|must wait|waits?)\b/i.test(clean)
      && !/\b(?:is|are)\s+(?:your|the) (?:job|task|goal)/i.test(clean)) continue;
    // A prohibition or a description carries across a list: "Do not merge, deploy, or push to main".
    let negated = false;
    let described = false;
    const pieces = clean.split(/(,|\s+(?:and then|and|then|but|or|nor|instead)\s+|\s*:\s+|\s+[-–—]\s+)/i);
    let joiner = '';
    for (let i = 0; i < pieces.length; i += 1) {
      if (i % 2) { joiner = pieces[i].trim().toLowerCase(); continue; }
      const clause = pieces[i].trim();
      if (!clause) continue;
      if (['but', 'instead', 'then', 'and then'].includes(joiner) || /^(?:then|but|instead|however|after that)\b/i.test(clause)) negated = described = false;
      if (joiner === ':') described = false;
      if (STARTS_NEGATED.test(clause) || STARTS_NEGATED.test(stripLeadIn(clause))) { negated = true; continue; }
      if (negated) continue;
      if (isAction(clause)) {
        if (!described) return REASONS.subagent;
        continue;
      }
      if (!described && instructsMidClause(clause)) return REASONS.subagent;
      if (!described && /^(?:once|when|after|if|as soon as|upon)\b/i.test(clause) && !NEGATION.test(clause)) {
        const m = /\s((?:(?:auto|squash)[- ]?)?(?:merge|deploy|redeploy|force[- ]?push)\s.*)$/i.exec(clause);
        if (m && !DESCRIPTIVE.test(clause.slice(0, m.index)) && isAction(m[1])) return REASONS.subagent;
      }
      if (NEGATION.test(clause) || /\bnothing\b/i.test(clause)) negated = true;
      else if (!/^(?:once|when|after|if|as soon as|upon|approve)\b/i.test(clause) && DESCRIPTIVE.test(clause)
        && /\b(?:whether|how|why|what|who|before|until|approval|permission|owner|only|wait\w*|await\w*|requires?|attempts?)\b/i.test(clause)) described = true;
      else described = false;
    }
  }
  return null;
}
