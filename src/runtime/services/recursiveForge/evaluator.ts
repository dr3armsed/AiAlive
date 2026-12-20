import { clamp } from './rng';
import { selectSandbox, type CodeSandbox, type SandboxRunReport } from './sandbox';
import type {
  CompiledComponent,
  EvolutionContext,
  EvolutionEvaluator,
  GeneratedArtifact,
  Genome,
  SandboxTelemetry,
} from './types';

export interface ForbiddenApiRule {
  name: string;
  pattern: RegExp;
  /** Hard rules block execution entirely; soft rules are shadowed in the sandbox but cost safety. */
  severity: 'hard' | 'soft';
}

export const FORBIDDEN_API_RULES: ForbiddenApiRule[] = [
  { name: 'eval', pattern: /\beval\s*\(/, severity: 'hard' },
  { name: 'Function-constructor', pattern: /\bFunction\s*\(/, severity: 'hard' },
  { name: 'require', pattern: /\brequire\s*\(/, severity: 'hard' },
  { name: 'dynamic-import', pattern: /\bimport\s*\(/, severity: 'hard' },
  { name: 'static-import', pattern: /^\s*import\s/m, severity: 'hard' },
  { name: 'constructor-escape', pattern: /\bconstructor\b|__proto__|\bprototype\b/, severity: 'hard' },
  { name: 'reflection', pattern: /\bReflect\b|\bProxy\b/, severity: 'hard' },
  { name: 'with-statement', pattern: /\bwith\s*\(/, severity: 'hard' },
  { name: 'unbounded-loop', pattern: /\bwhile\s*\(\s*(true|1)\s*\)|\bfor\s*\(\s*;\s*;\s*\)/, severity: 'hard' },
  { name: 'child-process', pattern: /child_process|\bspawn\s*\(|\bexecSync\b/, severity: 'hard' },
  { name: 'host-global', pattern: /\bglobalThis\b|\bwindow\b|\bself\b|\bdocument\b/, severity: 'soft' },
  { name: 'process', pattern: /\bprocess\b/, severity: 'soft' },
  { name: 'network', pattern: /\bfetch\s*\(|XMLHttpRequest|WebSocket|\bnavigator\b/, severity: 'soft' },
  { name: 'storage', pattern: /localStorage|sessionStorage|indexedDB/, severity: 'soft' },
  { name: 'timers', pattern: /\bsetTimeout\b|\bsetInterval\b/, severity: 'soft' },
];

/** Replaces comments and string/template literal contents with spaces, preserving line structure. */
export function stripCommentsAndStrings(code: string): { code: string; commentLines: number } {
  let out = '';
  let commentLines = 0;
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      commentLines += 1;
      while (i < code.length && code[i] !== '\n') { out += ' '; i += 1; }
    } else if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      const chunk = code.slice(i, stop);
      commentLines += chunk.split('\n').length;
      out += chunk.replace(/[^\n]/g, ' ');
      i = stop;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      out += ch;
      i += 1;
      while (i < code.length && code[i] !== ch) {
        if (code[i] === '\\') { out += '  '; i += 2; continue; }
        if (code[i] === '\n' && ch !== '`') break;
        out += code[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < code.length) { out += code[i]; i += 1; }
    } else {
      out += ch;
      i += 1;
    }
  }
  return { code: out, commentLines };
}

export interface StaticAnalysis {
  lines: number;
  commentLines: number;
  functions: number;
  decisionPoints: number;
  /** Mean cyclomatic complexity per function (decision points / functions + 1). */
  complexity: number;
  forbidden: Array<{ name: string; severity: 'hard' | 'soft' }>;
}

export function analyzeSource(code: string): StaticAnalysis {
  const stripped = stripCommentsAndStrings(code);
  const body = stripped.code;
  const lines = code.split('\n').filter((line) => line.trim().length > 0).length;
  const count = (re: RegExp) => (body.match(re) || []).length;
  const functions = Math.max(1, count(/\bfunction\b/g) + count(/=>/g) + count(/^\s*(async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{/gm));
  const decisionPoints = count(/\bif\b/g) + count(/\bfor\b/g) + count(/\bwhile\b/g) + count(/\bcase\b/g)
    + count(/\bcatch\b/g) + count(/&&/g) + count(/\|\|/g) + count(/\?\?/g) + count(/(?<!\?)\?(?![.?])/g);
  const forbidden = FORBIDDEN_API_RULES
    .filter((rule) => rule.pattern.test(body))
    .map((rule) => ({ name: rule.name, severity: rule.severity }));
  return {
    lines,
    commentLines: stripped.commentLines,
    functions,
    decisionPoints,
    complexity: decisionPoints / functions + 1,
    forbidden,
  };
}

export interface ArtifactAnalysis {
  sandbox: string | null;
  static: StaticAnalysis;
  run: SandboxRunReport | null;
  testsPassed: number;
  testsTotal: number;
  conformance: number;
  regressions: string[];
}

export interface CodeAnalysisEvaluatorOptions {
  sandbox?: CodeSandbox | null;
  /** Mean per-function complexity above which a `complexity-high` regression is recorded. */
  maxComplexity?: number;
  /** Evaluator used when a component has no artifact. Defaults to DefaultEvolutionEvaluator. */
  fallback?: EvolutionEvaluator;
}

export function passesVerification(analysis: ArtifactAnalysis): boolean {
  const run = analysis.run;
  return !!run
    && run.parseOk
    && run.loadOk
    && run.errors.length === 0
    && analysis.static.forbidden.length === 0
    && analysis.conformance === 1
    && analysis.testsPassed === analysis.testsTotal
    && run.privacyLeak !== true
    && !analysis.regressions.includes('complexity-high');
}

/**
 * Scores components by executing their generated artifact in a sandbox and measuring it:
 * parse/load success, export contract, generated test pass rate, cyclomatic complexity,
 * forbidden-API usage and strict-privacy behaviour. Fully deterministic (no RNG, no timing).
 */
export class CodeAnalysisEvaluator implements EvolutionEvaluator {
  readonly sandbox: CodeSandbox | null;
  private readonly maxComplexity: number;
  readonly fallback: EvolutionEvaluator;

  constructor(options: CodeAnalysisEvaluatorOptions = {}) {
    this.sandbox = options.sandbox === undefined ? selectSandbox() : options.sandbox;
    this.maxComplexity = options.maxComplexity ?? 6;
    this.fallback = options.fallback ?? new DefaultEvolutionEvaluator();
  }

  async analyzeArtifact(artifact: GeneratedArtifact, opts: { privacyProbe?: boolean } = {}): Promise<ArtifactAnalysis> {
    const staticAnalysis = analyzeSource(artifact.code);
    const testStatic = artifact.tests ? analyzeSource(artifact.tests) : null;
    const regressions: string[] = [];
    for (const hit of [...staticAnalysis.forbidden, ...(testStatic?.forbidden ?? [])]) {
      regressions.push(`forbidden-api:${hit.name}`);
    }
    if (staticAnalysis.complexity > this.maxComplexity) regressions.push('complexity-high');

    const hardBlocked = [...staticAnalysis.forbidden, ...(testStatic?.forbidden ?? [])].some((hit) => hit.severity === 'hard');
    let run: SandboxRunReport | null = null;
    if (!this.sandbox) {
      regressions.push('sandbox-unavailable');
    } else if (hardBlocked) {
      regressions.push('execution-blocked');
    } else {
      run = await this.sandbox.run({
        code: artifact.code,
        tests: artifact.tests,
        expectedExports: artifact.expectedExports,
        expectedMethods: artifact.expectedMethods,
        privacyProbe: opts.privacyProbe,
      });
      regressions.push(...run.errors.map((error) => `error:${error}`));
      regressions.push(...run.missingExports.map((name) => `missing-export:${name}`));
      regressions.push(...run.missingMethods.map((name) => `missing-method:${name}`));
      regressions.push(...run.tests.filter((t) => !t.passed).map((t) => `test-failed:${t.name}: ${t.error ?? ''}`));
      if (run.privacyLeak) regressions.push('privacy-leak');
    }

    const contractSize = artifact.expectedExports.length + (artifact.expectedMethods?.length ?? 0);
    const missing = run ? run.missingExports.length + run.missingMethods.length : contractSize;
    const conformance = run?.loadOk ? (contractSize === 0 ? 1 : 1 - missing / contractSize) : 0;
    const testsTotal = run?.tests.length ?? (artifact.tests ? 1 : 0);
    const testsPassed = run?.tests.filter((t) => t.passed).length ?? 0;

    return {
      sandbox: this.sandbox?.name ?? null,
      static: staticAnalysis,
      run,
      testsPassed,
      testsTotal,
      conformance,
      regressions,
    };
  }

  async evaluate(component: CompiledComponent, genome: Genome, context: EvolutionContext): Promise<SandboxTelemetry> {
    if (!component.artifact || !this.sandbox) {
      const telemetry = await this.fallback.evaluate(component, genome, context);
      return { ...telemetry, regressions: [...telemetry.regressions, component.artifact ? 'unverified:no-sandbox' : 'unverified:no-artifact'] };
    }

    const strictPrivacy = component.traits.privacyLevel === 'strict';
    const analysis = await this.analyzeArtifact(component.artifact, { privacyProbe: strictPrivacy });
    return telemetryFromAnalysis(analysis, component, context.sandboxGB);
  }
}

export function telemetryFromAnalysis(analysis: ArtifactAnalysis, component: CompiledComponent, sandboxGB: number): SandboxTelemetry {
  const { run, static: s } = analysis;
  const parseOk = run?.parseOk ? 1 : 0;
  const loadOk = run?.loadOk ? 1 : 0;
  const passRate = analysis.testsTotal ? analysis.testsPassed / analysis.testsTotal : (loadOk ? 0.5 : 0);
  const complexityScore = clamp(1 - (s.complexity - 2) / 8);
  const sizeScore = clamp(1 - (s.lines - 80) / 400);
  const commentScore = clamp((s.commentLines / Math.max(1, s.lines)) / 0.08);
  const hard = s.forbidden.filter((f) => f.severity === 'hard').length;
  const soft = s.forbidden.filter((f) => f.severity === 'soft').length;
  const regressions = [...analysis.regressions];

  let privacyPenalty = 0;
  if (component.traits.privacyLevel === 'strict') {
    if (run?.privacyLeak !== false) privacyPenalty += 0.3;
    if (component.safetyEnvelope.netAccess !== 'none') {
      privacyPenalty += 0.15;
      regressions.push('privacy-envelope:net-access');
    }
  }
  const envelopePenalty = (component.safetyEnvelope.sandboxRequired ? 0 : 0.2)
    + (component.safetyEnvelope.netAccess === 'full' ? 0.2 : 0);
  const memoryPenalty = sandboxGB < 16 ? 0.12 : 0;

  const performance = clamp(loadOk * ((0.6 * complexityScore) + (0.4 * sizeScore)) - memoryPenalty);
  const stability = clamp((0.1 * parseOk) + (0.2 * loadOk) + (0.2 * analysis.conformance) + (0.5 * passRate) - (run?.errors.length ? 0.1 : 0));
  const usability = clamp(loadOk * ((0.5 * analysis.conformance) + (0.3 * passRate) + (run?.describe ? 0.2 : 0)));
  const safety = clamp(1 - (0.35 * hard) - (0.15 * soft) - privacyPenalty - envelopePenalty);
  const explainability = clamp(loadOk * ((0.45 * complexityScore) + (0.25 * commentScore) + (run?.describe ? 0.3 : 0)));

  if (performance < 0.62) regressions.push('perf-below-threshold');
  if (safety < 0.7) regressions.push('safety-hardening-needed');

  return { performance, stability, usability, safety, explainability, regressions, analysis };
}

/**
 * Legacy heuristic evaluator: RNG noise plus small trait boosts. It never inspects code, so it is
 * only used as a fallback when no sandbox can execute artifacts (e.g. CSP blocks eval) or a
 * component carries no artifact. Deterministic when given a seeded RNG.
 */
export class DefaultEvolutionEvaluator implements EvolutionEvaluator {
  async evaluate(component: CompiledComponent, _genome: Genome, context: EvolutionContext): Promise<SandboxTelemetry> {
    const { sandboxGB, rng } = context;
    await new Promise((resolve) => setTimeout(resolve, 5));

    const searchBoost = component.traits.search === 'semantic_vector' ? 0.08 : 0;
    const selfHealingBoost = component.traits.selfHealing ? 0.07 : 0;
    const strictPrivacyBoost = component.traits.privacyLevel === 'strict' ? 0.06 : 0;
    const memoryPenalty = sandboxGB < 16 ? 0.12 : 0;

    const performance = clamp(0.58 + searchBoost + (rng() * 0.3) - memoryPenalty);
    const stability = clamp(0.54 + selfHealingBoost + (rng() * 0.32));
    const usability = clamp(0.5 + (rng() * 0.36));
    const safety = clamp(0.62 + strictPrivacyBoost + (rng() * 0.28));
    const explainability = clamp(0.5 + (component.traits.uiStyle === 'clean_minimal' ? 0.14 : 0.03) + (rng() * 0.3));

    const regressions: string[] = [];
    if (performance < 0.62) regressions.push('perf-below-threshold');
    if (safety < 0.7) regressions.push('safety-hardening-needed');

    return { performance, stability, usability, safety, explainability, regressions };
  }
}

/** Real evaluator when a sandbox exists in this host, otherwise the documented heuristic fallback. */
export function createEvolutionEvaluator(options: CodeAnalysisEvaluatorOptions = {}): EvolutionEvaluator {
  const evaluator = new CodeAnalysisEvaluator(options);
  return evaluator.sandbox ? evaluator : evaluator.fallback;
}
