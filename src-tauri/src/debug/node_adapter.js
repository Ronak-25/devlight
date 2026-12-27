// DevLite's debug adapter for Node: the Debug Adapter Protocol on stdin/stdout, Node's inspector
// (Chrome DevTools Protocol) on the other side. Run with `node -e`; needs nothing installed.
'use strict';
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

// ---- DAP side --------------------------------------------------------------------------------

let seq = 0;
function write(message) {
  const body = Buffer.from(JSON.stringify({ seq: ++seq, ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}
const event = (name, body) => write({ type: 'event', event: name, body });
const say = (text, category = 'console') => event('output', { category, output: text });

let input = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    const head = input.indexOf('\r\n\r\n');
    if (head < 0) return;
    const size = Number(/content-length:\s*(\d+)/i.exec(input.toString('latin1', 0, head))?.[1] ?? 0);
    if (input.length < head + 4 + size) return;
    const body = input.toString('utf8', head + 4, head + 4 + size);
    input = input.subarray(head + 4 + size);
    void onRequest(JSON.parse(body));
  }
});
process.stdin.on('end', () => quit());

async function onRequest(req) {
  if (req.type !== 'request') return;
  const reply = (extra) => write({ type: 'response', request_seq: req.seq, command: req.command, success: true, ...extra });
  try {
    const run = requests[req.command];
    if (!run) throw new Error(`not supported: ${req.command}`);
    const body = await run(req.arguments ?? {});
    reply({ body });
    if (req.command === 'launch' || req.command === 'attach') event('initialized');
    if (req.command === 'disconnect') setTimeout(quit, 20);
  } catch (e) {
    reply({ success: false, message: String(e?.message ?? e) });
  }
}

// ---- inspector side: a small WebSocket client -----------------------------------------------------

let socket = null;
let calls = 0;
const waiting = new Map();

function connect(address) {
  return new Promise((resolve, reject) => {
    const u = new URL(address);
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: u.pathname,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') },
    });
    req.on('error', reject);
    req.on('response', () => reject(new Error('Node refused the connection')));
    req.on('upgrade', (_res, s, first) => {
      socket = s;
      s.setNoDelay(true);
      let buf = first;
      let parts = [];
      const read = () => {
        for (;;) {
          if (buf.length < 2) return;
          let size = buf[1] & 127;
          let at = 2;
          if (size === 126) {
            if (buf.length < 4) return;
            size = buf.readUInt16BE(2);
            at = 4;
          } else if (size === 127) {
            if (buf.length < 10) return;
            size = Number(buf.readBigUInt64BE(2));
            at = 10;
          }
          if (buf.length < at + size) return;
          const op = buf[0] & 15;
          const last = (buf[0] & 128) !== 0;
          const data = buf.subarray(at, at + size);
          buf = buf.subarray(at + size);
          if (op === 8) return s.end();
          if (op === 9) frame(10, data);
          if (op > 2) continue;
          parts.push(data);
          if (!last) continue;
          const text = Buffer.concat(parts).toString('utf8');
          parts = [];
          onMessage(JSON.parse(text));
        }
      };
      s.on('data', (d) => {
        buf = buf.length ? Buffer.concat([buf, d]) : d;
        read();
      });
      s.on('error', () => undefined);
      s.on('close', () => {
        socket = null;
        for (const w of waiting.values()) w.reject(new Error('The program has ended.'));
        waiting.clear();
        if (!child) ended();
      });
      resolve();
      read();
    });
    req.end();
  });
}

function frame(op, data) {
  if (!socket) return;
  const mask = crypto.randomBytes(4);
  let head;
  if (data.length < 126) head = Buffer.from([128 | op, 128 | data.length]);
  else if (data.length < 65536) {
    head = Buffer.alloc(4);
    head[0] = 128 | op;
    head[1] = 128 | 126;
    head.writeUInt16BE(data.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 128 | op;
    head[1] = 128 | 127;
    head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  const body = Buffer.from(data);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  socket.write(Buffer.concat([head, mask, body]));
}

function cdp(method, params = {}) {
  if (!socket) return Promise.reject(new Error('The program is not running.'));
  const id = ++calls;
  frame(1, Buffer.from(JSON.stringify({ id, method, params })));
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}

function onMessage(m) {
  if (m.id) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.reject(new Error(m.error.message));
    else w?.resolve(m.result);
  } else events[m.method]?.(m.params);
}

// ---- the program ----------------------------------------------------------------------------------

let child = null;
let over = false;
let stopOnEntry = false;
let started = false;

function ended(code) {
  if (over) return;
  over = true;
  if (code !== undefined) event('exited', { exitCode: code ?? 0 });
  event('terminated');
}

function quit() {
  child?.kill('SIGKILL');
  process.exit(0);
}

/** Node reads TypeScript itself from 22.18; before that, with the project's own tsx. */
function typescriptArgs(program) {
  if (!/\.[mc]?tsx?$/.test(program)) return [];
  for (let dir = path.dirname(program); ; dir = path.dirname(dir)) {
    const tsx = path.join(dir, 'node_modules/tsx/dist/loader.mjs');
    if (fs.existsSync(tsx)) return ['--import', pathToFileURL(tsx).href];
    if (dir === path.dirname(dir)) break;
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (/x$/.test(program) || major < 22 || (major === 22 && minor < 18)) {
    throw new Error(`Node ${process.versions.node} cannot run this file by itself. Add "tsx" to the project (npm install -D tsx)${/x$/.test(program) ? '' : ', or use Node 22.18 or newer'}.`);
  }
  return [];
}

const requests = {
  initialize: () => ({
    supportsConfigurationDoneRequest: true,
    supportsConditionalBreakpoints: true,
    supportsLogPoints: true,
    supportsEvaluateForHovers: true,
    supportTerminateDebuggee: true,
    exceptionBreakpointFilters: [
      { filter: 'uncaught', label: 'Uncaught errors', default: true },
      { filter: 'all', label: 'All errors', default: false },
    ],
  }),

  async launch(a) {
    if (!a.program) throw new Error('No program to run.');
    stopOnEntry = a.stopOnEntry === true;
    const program = path.resolve(a.cwd ?? '.', a.program);
    const args = ['--inspect-brk=127.0.0.1:0', ...(a.runtimeArgs ?? []), ...typescriptArgs(program), program, ...(a.args ?? [])];
    const env = { ...process.env, ...a.env };
    // The program's own Node processes are not debugged.
    delete env.NODE_OPTIONS;
    if (a.env?.NODE_OPTIONS) env.NODE_OPTIONS = a.env.NODE_OPTIONS;
    child = spawn(process.execPath, args, { cwd: a.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8').on('data', (s) => say(s, 'stdout'));
    const address = await new Promise((resolve, reject) => {
      let err = '';
      let found = false;
      child.on('error', reject);
      child.stderr.setEncoding('utf8').on('data', (s) => {
        if (!found) {
          err += s;
          const m = /Debugger listening on (ws:\S+)/.exec(err);
          if (!m) return;
          found = true;
          resolve(m[1]);
          s = err.slice(m.index + m[0].length);
        }
        // It has finished, and waits for this program to let go.
        if (s.includes('Waiting for the debugger to disconnect')) socket?.end();
        const rest = s.replace(/^(?:For help, see: https:\/\/nodejs.org\S*|Debugger (?:attached|listening|ending)\b.*|Waiting for the debugger to disconnect\.\.\.)\n?/gm, '').replace(/^\n+$/, '');
        if (rest) say(rest, 'stderr');
      });
      child.on('close', (code) => {
        if (!found) reject(new Error(err.trim() || `Node ended with code ${code}`));
        child = null;
        ended(code);
      });
    });
    await connect(address);
    await begin();
  },

  async attach(a) {
    started = true;
    const port = Number(a.port ?? 9229);
    const list = await new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: '/json/list' }, (res) => {
          let s = '';
          res.on('data', (d) => (s += d)).on('end', () => resolve(JSON.parse(s)));
        })
        .on('error', () => reject(new Error(`No Node program is waiting on port ${port}. Start it with: node --inspect=${port} …`)));
    });
    await connect(list[0].webSocketDebuggerUrl);
    await begin();
  },

  async setBreakpoints(a) {
    const file = a.source.path;
    const old = breakpoints.get(file);
    const list = (a.breakpoints ?? []).map((b) => ({
      line: b.line,
      column: b.column,
      condition: b.logMessage ? logExpression(b.logMessage, b.condition) : b.condition || undefined,
      id: ++breakpointId,
      cdp: [],
      verified: false,
    }));
    breakpoints.set(file, list);
    for (const b of old ?? []) for (const id of b.cdp) await cdp('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
    for (const b of list) await place(file, b);
    return { breakpoints: list.map(shown) };
  },

  async setExceptionBreakpoints(a) {
    const f = a.filters ?? [];
    await cdp('Debugger.setPauseOnExceptions', { state: f.includes('all') ? 'all' : f.includes('uncaught') ? 'uncaught' : 'none' });
  },

  async configurationDone() {
    await cdp('Runtime.runIfWaitingForDebugger');
  },

  threads: () => ({ threads: [{ id: 1, name: 'Main' }] }),

  stackTrace(a) {
    const from = a.startFrame ?? 0;
    const list = frames.slice(from, a.levels ? from + a.levels : undefined);
    return {
      totalFrames: frames.length,
      stackFrames: list.map((f, i) => {
        const at = placeOf(f.location);
        const inside = !at.file;
        return {
          id: from + i + 1,
          name: f.functionName || (f.scopeChain[0]?.type === 'module' || from + i === frames.length - 1 ? '(top level)' : '(anonymous)'),
          line: at.line,
          column: at.column,
          ...(inside ? { presentationHint: 'subtle' } : { source: { name: path.basename(at.file), path: at.file } }),
        };
      }),
    };
  },

  scopes(a) {
    const f = frames[a.frameId - 1];
    if (!f) return { scopes: [] };
    const names = { local: 'Local', closure: 'Closure', block: 'Block', module: 'Module', catch: 'Catch', script: 'Script', with: 'With' };
    return {
      scopes: f.scopeChain
        .filter((s) => names[s.type])
        .map((s, i) => ({
          name: names[s.type] + (s.type === 'closure' && s.name ? ` (${s.name})` : ''),
          variablesReference: keep(s.object.objectId, i === 0 ? [['this', f.this], ...(f.returnValue ? [['(returns)', f.returnValue]] : [])] : []),
          expensive: false,
        })),
    };
  },

  async variables(a) {
    const o = objects.get(a.variablesReference);
    if (!o) return { variables: [] };
    const r = await cdp('Runtime.getProperties', { objectId: o.id, ownProperties: true, generatePreview: true });
    const out = [];
    for (const [name, v] of o.first) if (v && v.type !== 'undefined') out.push(variable(name, v));
    const list = r.result.filter((p) => p.enumerable || !o.first.length || p.value);
    list.sort((x, y) => Number(y.enumerable) - Number(x.enumerable));
    for (const p of list.slice(0, 1000)) {
      if (p.name === '__proto__') continue;
      if (p.value) out.push(variable(p.name, p.value));
      else if (p.get && p.get.type !== 'undefined') out.push({ name: p.name, value: '(getter)', variablesReference: 0 });
    }
    if (list.length > 1000) out.push({ name: '…', value: `${list.length - 1000} more`, variablesReference: 0 });
    for (const p of r.internalProperties ?? []) if (p.value && /^\[\[(Entries|PromiseState|PromiseResult)\]\]$/.test(p.name)) out.push(variable(p.name, p.value));
    return { variables: out };
  },

  async evaluate(a) {
    const f = a.frameId ? frames[a.frameId - 1] : undefined;
    const hover = a.context === 'hover' || a.context === 'watch';
    const opts = { expression: a.expression, generatePreview: true, objectGroup: 'devlite', silent: true, includeCommandLineAPI: true, ...(hover ? { throwOnSideEffect: a.context === 'hover' } : {}) };
    const r = f ? await cdp('Debugger.evaluateOnCallFrame', { callFrameId: f.callFrameId, ...opts }) : await cdp('Runtime.evaluate', { ...opts, replMode: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0]);
    const v = variable('', r.result);
    return { result: v.value, type: v.type, variablesReference: v.variablesReference };
  },

  continue: async () => (await cdp('Debugger.resume'), { allThreadsContinued: true }),
  next: () => cdp('Debugger.stepOver').then(() => undefined),
  stepIn: () => cdp('Debugger.stepInto').then(() => undefined),
  stepOut: () => cdp('Debugger.stepOut').then(() => undefined),
  pause: () => cdp('Debugger.pause').then(() => undefined),

  disconnect() {
    child?.kill('SIGKILL');
    socket?.end();
  },
};

async function begin() {
  await cdp('Runtime.enable');
  await cdp('Debugger.enable');
  await cdp('Debugger.setBlackboxPatterns', { patterns: ['^node:', '^evalmachine', '/node_modules/tsx/'] }).catch(() => undefined);
  await cdp('Debugger.setAsyncCallStackDepth', { maxDepth: 0 });
  // Stops before a compiled file runs, so breakpoints in its source can be placed first.
  await cdp('Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptWithSourceMapExecution' }).catch(() => undefined);
}

// ---- where things are: scripts, source maps, breakpoints --------------------------------------------

/** scriptId → { file, map } */
const scripts = new Map();
/** file → [{ line, column, condition, id, cdp, verified }] */
const breakpoints = new Map();
let breakpointId = 0;

const toFile = (url) => {
  try {
    return url.startsWith('file:') ? fileURLToPath(url) : path.isAbsolute(url) ? url : null;
  } catch {
    return null;
  }
};

const shown = (b) => ({ id: b.id, verified: b.verified, line: b.at ?? b.line });

function logExpression(message, condition) {
  const text = '`' + message.replace(/[`\\]|\$(?=\{)/g, '\\$&').replace(/\{([^{}]*)\}/g, '${$1}') + '`';
  return `${condition ? `(${condition}) && ` : ''}(console.log(${text}), false)`;
}

const plain = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Node names some files by address and some (TypeScript it reads itself) by path. */
async function place(file, b) {
  // As the file itself, now or when it is loaded.
  const r = await cdp('Debugger.setBreakpointByUrl', { urlRegex: `^(?:${plain(pathToFileURL(file).href)}|${plain(file)})$`, lineNumber: b.line - 1, columnNumber: b.column ? b.column - 1 : 0, condition: b.condition }).catch(() => null);
  if (r) {
    b.cdp.push(r.breakpointId);
    if (r.locations[0]) settle(b, r.locations[0].lineNumber + 1);
  }
  // In files compiled from it.
  for (const [scriptId, s] of scripts) if (s.map?.files.has(file) && (s.placed || !child)) await placeIn(scriptId, s, file, b);
}

async function placeIn(scriptId, s, file, b) {
  const at = s.map.toCompiled(file, b.line);
  if (!at) return;
  const r = await cdp('Debugger.setBreakpoint', { location: { scriptId, lineNumber: at.line, columnNumber: at.column }, condition: b.condition }).catch(() => null);
  if (!r) return;
  b.cdp.push(r.breakpointId);
  settle(b, at.source);
  return r.actualLocation;
}

function settle(b, line) {
  if (b.verified) return;
  b.verified = true;
  b.at = line;
  event('breakpoint', { reason: 'changed', breakpoint: shown(b) });
}

function placeOf(location) {
  const s = scripts.get(location.scriptId);
  const column = location.columnNumber ?? 0;
  const from = s?.map?.toSource(location.lineNumber, column);
  return from ?? { file: s?.file ?? null, line: location.lineNumber + 1, column: column + 1 };
}

const VLQ = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));

/** Reads a source map (version 3). */
function readMap(json, dir) {
  const base = json.sourceRoot ? path.resolve(dir, toFile(json.sourceRoot) ?? json.sourceRoot) : dir;
  const files = json.sources.map((s) => toFile(s ?? '') ?? path.resolve(base, s ?? ''));
  const lines = [];
  let source = 0;
  let line = 0;
  let column = 0;
  for (const text of json.mappings.split(';')) {
    const out = [];
    let compiled = 0;
    for (const seg of text ? text.split(',') : []) {
      const n = [];
      let value = 0;
      let shift = 0;
      for (const c of seg) {
        const d = VLQ.get(c);
        value += (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          n.push(value & 1 ? -(value >> 1) : value >> 1);
          value = shift = 0;
        }
      }
      compiled += n[0];
      if (n.length < 4) continue;
      source += n[1];
      line += n[2];
      column += n[3];
      out.push({ compiled, source, line, column });
    }
    lines.push(out);
  }
  return {
    files: new Set(files),
    toSource(l, c) {
      const on = lines[l];
      if (!on?.length) return null;
      let hit = on[0];
      for (const m of on) if (m.compiled <= c) hit = m;
      return { file: files[hit.source], line: hit.line + 1, column: hit.column + 1 };
    },
    /** The first code on that line, or on the first one after it that has any. */
    toCompiled(file, wanted) {
      const s = files.indexOf(file);
      let best = null;
      lines.forEach((on, l) => {
        for (const m of on) {
          if (m.source !== s || m.line + 1 < wanted) continue;
          if (!best || m.line + 1 < best.source) best = { line: l, column: m.compiled, source: m.line + 1 };
        }
      });
      return best;
    },
  };
}

function loadMap(url, file) {
  try {
    const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/s.exec(url);
    const dir = file ? path.dirname(file) : process.cwd();
    if (inline) return readMap(JSON.parse(inline[1] ? Buffer.from(inline[2], 'base64').toString() : decodeURIComponent(inline[2])), dir);
    const at = toFile(url) ?? (/^[a-z]+:/i.test(url) ? null : path.resolve(dir, url));
    if (!at || fs.statSync(at).size > 64 * 1024 * 1024) return null;
    return readMap(JSON.parse(fs.readFileSync(at, 'utf8')), path.dirname(at));
  } catch {
    return null;
  }
}

// ---- while it is stopped ----------------------------------------------------------------------------

let frames = [];
/** variablesReference → { id, first } */
const objects = new Map();
let nextObject = 0;

function keep(id, first = []) {
  if (!id) return 0;
  objects.set(++nextObject, { id, first });
  return nextObject;
}

function preview(p, inner) {
  const v = (x) => (x.type === 'string' ? JSON.stringify(x.value) : x.type === 'object' && x.value === 'Object' ? '{…}' : x.type === 'function' ? 'ƒ' : x.value);
  const more = p.overflow ? ', …' : '';
  if (p.entries) return `${p.description} {${p.entries.map((e) => (e.key ? `${e.key.description} → ` : '') + e.value.description).join(', ')}${more}}`;
  if (p.subtype === 'array') return `${inner} [${p.properties.map(v).join(', ')}${more}]`;
  const body = p.properties.map((x) => `${x.name}: ${v(x)}`).join(', ') + more;
  return `${inner === 'Object' ? '' : `${inner} `}{${body}}`;
}

function variable(name, v) {
  let value;
  if (v.type === 'string') value = JSON.stringify(v.value);
  else if (v.type === 'function') value = `ƒ ${/^(?:async\s*)?(?:function\*?\s*)?([\w$]*)/.exec(v.description ?? '')?.[1] ?? ''}()`;
  else if (v.subtype === 'error') value = v.description.split('\n')[0];
  else if (v.preview && ['object', undefined].includes(v.type) && !['date', 'regexp', 'null'].includes(v.subtype)) value = preview(v.preview, v.description);
  else value = v.unserializableValue ?? v.description ?? String(v.value ?? v.type);
  if (value.length > 2000) value = value.slice(0, 2000) + '…';
  return { name, value, type: v.className ?? v.type, variablesReference: v.type === 'object' && v.subtype !== 'null' ? keep(v.objectId) : 0 };
}

const events = {
  'Debugger.scriptParsed'(p) {
    if (!p.url || p.url.startsWith('node:')) return;
    const file = toFile(p.url);
    const map = p.sourceMapURL ? loadMap(p.sourceMapURL, file) : null;
    scripts.set(p.scriptId, { file, map, placed: false });
  },
  'Debugger.breakpointResolved'(p) {
    for (const list of breakpoints.values()) for (const b of list) if (b.cdp.includes(p.breakpointId)) settle(b, placeOf(p.location).line);
  },
  async 'Debugger.paused'(p) {
    const top = p.callFrames[0];
    const hits = (p.hitBreakpoints ?? []).filter((id) => !id.startsWith('instrumentation:'));
    // About to run a compiled file: its source's breakpoints go in now.
    const at = top?.location;
    const id = p.data?.scriptId ?? at?.scriptId;
    const s = scripts.get(id);
    let here = false;
    if (s?.map && !s.placed) {
      s.placed = true;
      for (const [file, list] of breakpoints) {
        if (!s.map.files.has(file)) continue;
        for (const b of list) {
          const l = await placeIn(id, s, file, b);
          here ||= !b.condition && l?.lineNumber === at?.lineNumber && l?.columnNumber === at?.columnNumber;
        }
      }
    }
    // Stopped by --inspect-brk or by the step above, not by the user.
    const entry = !started;
    started = true;
    if (!hits.length && !here && (p.reason === 'instrumentation' || (entry && !stopOnEntry))) return void cdp('Debugger.resume').catch(() => undefined);
    frames = p.callFrames;
    objects.clear();
    const error = p.reason === 'exception' || p.reason === 'promiseRejection';
    const hit = here || hits.length > 0;
    event('stopped', {
      reason: error ? 'exception' : hit ? 'breakpoint' : p.reason === 'other' ? 'step' : 'pause',
      ...(error ? { text: (p.data?.description ?? String(p.data?.value ?? 'Error')).split('\n')[0] } : {}),
      threadId: 1,
      allThreadsStopped: true,
    });
  },
  'Debugger.resumed'() {
    if (!frames.length) return;
    frames = [];
    objects.clear();
    event('continued', { threadId: 1, allThreadsContinued: true });
  },
};
