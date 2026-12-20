import { CodeAnalysisEvaluator, passesVerification, type ArtifactAnalysis } from './evaluator';
import { selectSandbox } from './sandbox';
import type { GeneratedArtifact } from './types';

export interface CodeBlock {
  lang: string;
  code: string;
}

export type SelfModVerificationStatus = 'verified' | 'failed' | 'no_code';

export interface SelfModVerification {
  status: SelfModVerificationStatus;
  verified: boolean;
  reasons: string[];
  blocks: number;
  testsPassed: number;
  testsTotal: number;
  checkedAt: number;
}

const JS_LANGS = new Set(['', 'js', 'javascript', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'typescript']);

export function extractCodeBlocks(text: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const re = /```([\w+-]*)[^\n]*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    blocks.push({ lang: match[1].toLowerCase(), code: match[2] });
  }
  return blocks;
}

function bracketDelta(line: string): number {
  const stripped = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
  return (stripped.match(/[([{]/g)?.length ?? 0) - (stripped.match(/[)\]}]/g)?.length ?? 0);
}

/** Separates top-level `test(...)` calls from implementation code inside one fenced block. */
export function splitTests(code: string): { code: string; tests: string } {
  const codeLines: string[] = [];
  const testLines: string[] = [];
  let depth = 0;
  for (const line of code.split('\n')) {
    if (depth > 0 || /^test\s*\(/.test(line)) {
      testLines.push(line);
      depth = Math.max(0, depth + bracketDelta(line));
    } else {
      codeLines.push(line);
    }
  }
  return { code: codeLines.join('\n').trim(), tests: testLines.join('\n').trim() };
}

/** Rewrites ES module `export` syntax to CommonJS assignments the sandbox understands. */
export function toSandboxScript(code: string): { code: string; exports: string[] } {
  const names: string[] = [];
  let out = code.replace(/^\s*export\s+default\s+/gm, () => {
    names.push('default');
    return 'exports.default = ';
  });
  out = out.replace(/^(\s*)export\s+((?:async\s+)?function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (_m, indent: string, kind: string, name: string) => {
    names.push(name);
    return `${indent}${kind} ${name}`;
  });
  out = out.replace(/^(\s*)export\s*\{([^}]*)\}\s*;?[ \t]*$/gm, (_m, indent: string, list: string) => {
    const assigns = list.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
      const [local, exported = local] = part.split(/\s+as\s+/).map((x) => x.trim());
      names.push(exported);
      return `exports.${exported} = ${local};`;
    });
    return indent + assigns.join(' ');
  });
  const tail = names.filter((n) => n !== 'default' && !new RegExp(`exports\\.${n} = `).test(out))
    .map((n) => `exports.${n} = ${n};`).join('\n');
  return { code: tail ? `${out}\n${tail}` : out, exports: names.filter((n) => n !== 'default') };
}

/** Lets produced tests reference exports directly or via `module.exports`, as they would in a real module. */
function testPrelude(exportNames: string[]): string {
  const direct = exportNames.map((n) => `var ${n} = mod.${n};`).join(' ');
  return `var module = { exports: mod }; var exports = mod; ${direct}\n`;
}

function reasonsFromAnalysis(analysis: ArtifactAnalysis, lang: string): string[] {
  const reasons = [...analysis.regressions.filter((r) => r !== 'perf-below-threshold')];
  const parseError = analysis.run && !analysis.run.parseOk;
  if (parseError && /^(ts|tsx|typescript|jsx)$/.test(lang)) {
    reasons.push(`unsupported-syntax:${lang} (sandbox executes plain JavaScript only)`);
  }
  return reasons;
}

/**
 * Verifies a self-modification by running any JavaScript it produced through the code evaluator.
 * `verified` is true only when every code block parses, loads, avoids forbidden APIs and passes the
 * tests that accompany it. Declarations without code stay unverified with status `no_code`.
 */
export async function verifySelfModification(
  responseText: string,
  options: { evaluator?: CodeAnalysisEvaluator; now?: number } = {},
): Promise<SelfModVerification> {
  const checkedAt = options.now ?? Date.now();
  const blocks = extractCodeBlocks(responseText);
  if (!blocks.length) {
    return { status: 'no_code', verified: false, reasons: ['no code produced'], blocks: 0, testsPassed: 0, testsTotal: 0, checkedAt };
  }

  const reasons: string[] = [];
  const unsupported = blocks.filter((b) => !JS_LANGS.has(b.lang));
  for (const block of unsupported) reasons.push(`unsupported-language:${block.lang}`);

  const jsBlocks = blocks.filter((b) => JS_LANGS.has(b.lang));
  const parts = jsBlocks.map((b) => ({ lang: b.lang, ...splitTests(b.code) }));
  const testBlocks = parts.filter((b) => b.tests).map((b) => ({ lang: b.lang, code: b.tests }));
  const codeBlocks = parts.filter((b) => b.code).map((b) => ({ lang: b.lang, code: b.code }));
  if (!codeBlocks.length && !unsupported.length) reasons.push('only tests produced, no implementation');

  const evaluator = options.evaluator ?? new CodeAnalysisEvaluator({ sandbox: selectSandbox() });
  if (!evaluator.sandbox) reasons.push('sandbox-unavailable');

  let testsPassed = 0;
  let testsTotal = 0;
  if (codeBlocks.length && evaluator.sandbox) {
    const script = toSandboxScript(codeBlocks.map((b) => b.code).join('\n'));
    const artifact: GeneratedArtifact = {
      language: 'js',
      code: script.code,
      tests: testBlocks.length ? testPrelude(script.exports) + testBlocks.map((b) => b.code).join('\n') : undefined,
      expectedExports: [],
    };
    const analysis = await evaluator.analyzeArtifact(artifact);
    testsPassed = analysis.testsPassed;
    testsTotal = analysis.testsTotal;
    if (!passesVerification(analysis)) {
      const lang = codeBlocks[0].lang;
      const found = reasonsFromAnalysis(analysis, lang);
      reasons.push(...(found.length ? found : ['verification failed']));
    }
  }

  const verified = reasons.length === 0;
  return { status: verified ? 'verified' : 'failed', verified, reasons, blocks: blocks.length, testsPassed, testsTotal, checkedAt };
}

export interface SelfModLogEntry {
  id: string;
  verified?: boolean;
  verifiedAt?: number | null;
  [key: string]: unknown;
}

/** Applies a verification result to the matching log entry without touching others. */
export function applySelfModVerification<T extends SelfModLogEntry>(log: T[], modId: string, result: SelfModVerification): T[] {
  return log.map((entry) => (entry.id === modId
    ? {
      ...entry,
      verified: result.verified,
      verifiedAt: result.verified ? result.checkedAt : null,
      verification: { status: result.status, reasons: result.reasons, testsPassed: result.testsPassed, testsTotal: result.testsTotal, checkedAt: result.checkedAt },
    }
    : entry));
}
