/**
 * Execution sandboxes for generated code.
 *
 * Every sandbox runs the same plain-JS harness, so results are comparable regardless of host:
 *  - WorkerSandbox: browser Web Worker, no DOM, terminated on timeout (preferred for untrusted code).
 *  - NodeVmSandbox: Node `vm` context with a synchronous timeout (inject the `vm` module).
 *  - FunctionSandbox: same-realm `new Function` with host globals shadowed. Best effort only — it is
 *    not a security boundary, which is why callers gate execution on the static scan in evaluator.ts.
 */

export interface SandboxPayload {
  code: string;
  tests?: string;
  expectedExports: string[];
  expectedMethods?: string[];
  privacyProbe?: boolean;
}

export interface SandboxTestResult {
  name: string;
  passed: boolean;
  error?: string;
}

export interface SandboxRunReport {
  parseOk: boolean;
  loadOk: boolean;
  errors: string[];
  missingExports: string[];
  missingMethods: string[];
  describe: string | null;
  privacyLeak: boolean | null;
  tests: SandboxTestResult[];
}

export interface CodeSandbox {
  readonly name: string;
  isAvailable(): boolean;
  run(payload: SandboxPayload): Promise<SandboxRunReport>;
}

export const SHADOWED_GLOBALS = [
  'globalThis', 'window', 'self', 'document', 'process', 'require', 'fetch', 'XMLHttpRequest',
  'WebSocket', 'localStorage', 'sessionStorage', 'indexedDB', 'importScripts', 'postMessage',
  'setTimeout', 'setInterval', 'Function', 'navigator', 'location',
];

/** Plain ES2020 source; evaluated inside each sandbox realm. Must not depend on module scope. */
export const HARNESS_SOURCE = `async function (payload) {
  var F = Function;
  var SHADOW = ${JSON.stringify(SHADOWED_GLOBALS)};
  var report = { parseOk: false, loadOk: false, errors: [], missingExports: [], missingMethods: [], describe: null, privacyLeak: null, tests: [] };
  function msg(e) { return e && e.message ? String(e.message) : String(e); }
  function compile(params, body) { return F.apply(null, params.concat(SHADOW, ['"use strict";\\n' + body])); }
  function call(fn, args) { return fn.apply(undefined, args.concat(SHADOW.map(function () { return undefined; }))); }
  var loader;
  try { loader = compile(['module', 'exports'], payload.code); report.parseOk = true; }
  catch (e) { report.errors.push('parse: ' + msg(e)); return report; }
  var module = { exports: {} };
  try { call(loader, [module, module.exports]); report.loadOk = true; }
  catch (e) { report.errors.push('load: ' + msg(e)); return report; }
  var mod = module.exports || {};
  for (var i = 0; i < payload.expectedExports.length; i++) {
    if (typeof mod[payload.expectedExports[i]] !== 'function') report.missingExports.push(payload.expectedExports[i]);
  }
  var instance = null;
  var factoryName = payload.expectedExports[0];
  if (factoryName && typeof mod[factoryName] === 'function' && payload.expectedMethods && payload.expectedMethods.length) {
    try { instance = mod[factoryName](); }
    catch (e) { report.errors.push('factory: ' + msg(e)); }
    for (var j = 0; j < payload.expectedMethods.length; j++) {
      var m = payload.expectedMethods[j];
      if (!instance || typeof instance[m] !== 'function') report.missingMethods.push(m);
    }
    if (instance && typeof instance.describe === 'function') {
      try { var d = instance.describe(); report.describe = typeof d === 'string' ? d : null; }
      catch (e) { report.errors.push('describe: ' + msg(e)); }
    }
  }
  if (payload.privacyProbe && instance && typeof instance.ingest === 'function' && typeof instance.handle === 'function') {
    try {
      instance.ingest('contact ada@example.com or 555-123-4567 about the compositor');
      var out = String(instance.handle('compositor'));
      if (typeof instance.search === 'function') out += JSON.stringify(instance.search('compositor', 5));
      report.privacyLeak = out.indexOf('ada@example.com') !== -1 || out.indexOf('555-123-4567') !== -1;
    } catch (e) { report.errors.push('privacy-probe: ' + msg(e)); report.privacyLeak = null; }
  }
  if (payload.tests) {
    var cases = [];
    var assert = {
      ok: function (v, m) { if (!v) throw new Error(m || 'assert.ok failed'); },
      equal: function (a, b, m) { if (a !== b) throw new Error(m || ('expected ' + JSON.stringify(a) + ' to equal ' + JSON.stringify(b))); },
      deepEqual: function (a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(m || 'deepEqual failed'); },
      throws: function (fn, m) { var threw = false; try { fn(); } catch (e) { threw = true; } if (!threw) throw new Error(m || 'expected throw'); }
    };
    var registrar;
    try { registrar = compile(['test', 'assert', 'mod'], payload.tests); }
    catch (e) { report.errors.push('tests-parse: ' + msg(e)); return report; }
    try { call(registrar, [function (name, fn) { cases.push({ name: String(name), fn: fn }); }, assert, mod]); }
    catch (e) { report.errors.push('tests-load: ' + msg(e)); return report; }
    for (var k = 0; k < cases.length; k++) {
      try { await cases[k].fn(); report.tests.push({ name: cases[k].name, passed: true }); }
      catch (e) { report.tests.push({ name: cases[k].name, passed: false, error: msg(e) }); }
    }
  }
  return report;
}`;

function failedReport(error: string): SandboxRunReport {
  return { parseOk: false, loadOk: false, errors: [error], missingExports: [], missingMethods: [], describe: null, privacyLeak: null, tests: [] };
}

function normalizeReport(raw: unknown): SandboxRunReport {
  if (typeof raw === 'string') return JSON.parse(raw) as SandboxRunReport;
  return JSON.parse(JSON.stringify(raw)) as SandboxRunReport;
}

export class FunctionSandbox implements CodeSandbox {
  readonly name = 'function';

  isAvailable(): boolean {
    try {
      return new Function('return 1')() === 1;
    } catch {
      return false;
    }
  }

  async run(payload: SandboxPayload): Promise<SandboxRunReport> {
    try {
      const harness = new Function(`return (${HARNESS_SOURCE});`)() as (p: SandboxPayload) => Promise<unknown>;
      return normalizeReport(await harness(payload));
    } catch (e) {
      return failedReport(`sandbox: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Minimal slice of Node's `vm` module, injected so browser bundles never import it. */
export interface NodeVmLike {
  createContext(context: Record<string, unknown>): object;
  runInContext(code: string, context: object, options?: { timeout?: number }): unknown;
}

export class NodeVmSandbox implements CodeSandbox {
  readonly name = 'node-vm';

  constructor(private readonly vm: NodeVmLike, private readonly timeoutMs = 1000) {}

  isAvailable(): boolean {
    return typeof this.vm?.runInContext === 'function';
  }

  async run(payload: SandboxPayload): Promise<SandboxRunReport> {
    try {
      const context = this.vm.createContext({ __payload: payload });
      const pending = this.vm.runInContext(
        `(${HARNESS_SOURCE})(__payload).then(function (r) { return JSON.stringify(r); })`,
        context,
        { timeout: this.timeoutMs },
      ) as Promise<string>;
      return normalizeReport(await pending);
    } catch (e) {
      return failedReport(`sandbox: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export class WorkerSandbox implements CodeSandbox {
  readonly name = 'web-worker';

  constructor(private readonly timeoutMs = 2000) {}

  isAvailable(): boolean {
    return typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function';
  }

  run(payload: SandboxPayload): Promise<SandboxRunReport> {
    const source = `var __h = (${HARNESS_SOURCE});\nself.onmessage = function (e) { __h(e.data).then(function (r) { self.postMessage(JSON.stringify(r)); }, function (err) { self.postMessage(JSON.stringify({ parseOk: false, loadOk: false, errors: ['harness: ' + String(err)], missingExports: [], missingMethods: [], describe: null, privacyLeak: null, tests: [] })); }); };`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url);
    return new Promise<SandboxRunReport>((resolve) => {
      const finish = (report: SandboxRunReport) => {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve(report);
      };
      const timer = setTimeout(() => finish(failedReport(`timeout: exceeded ${this.timeoutMs}ms`)), this.timeoutMs);
      worker.onmessage = (event: MessageEvent) => finish(normalizeReport(event.data));
      worker.onerror = (event: ErrorEvent) => finish(failedReport(`worker: ${event.message}`));
      worker.postMessage(payload);
    });
  }
}

/**
 * Picks the strongest sandbox available in this host. Returns null when nothing can execute code
 * (e.g. a CSP forbidding eval), in which case callers fall back to DefaultEvolutionEvaluator.
 */
export function selectSandbox(): CodeSandbox | null {
  const candidates: CodeSandbox[] = [new WorkerSandbox(), new FunctionSandbox()];
  return candidates.find((sandbox) => sandbox.isAvailable()) ?? null;
}
