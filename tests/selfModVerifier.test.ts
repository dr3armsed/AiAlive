import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FunctionSandbox,
  CodeAnalysisEvaluator,
  applySelfModVerification,
  extractCodeBlocks,
  toSandboxScript,
  verifySelfModification,
} from '../src/runtime/services/recursiveForge/index';
// @ts-expect-error Genco is plain JSX without type declarations.
import { __gencoTesting as genco } from '../src/creationTypes/Codebase/Genco.jsx';

const evaluator = new CodeAnalysisEvaluator({ sandbox: new FunctionSandbox() });

const GOOD = [
  'I have decided to integrate a confidence decay helper into my memory system.',
  '```js',
  '// Halves confidence per elapsed half-life.',
  'export function decay(confidence, elapsed, halfLife) {',
  '  if (halfLife <= 0) return confidence;',
  '  return confidence * Math.pow(0.5, elapsed / halfLife);',
  '}',
  '```',
  '```js',
  "test('halves after one half-life', () => { assert.equal(module.exports.decay(0.8, 10, 10), 0.4); });",
  "test('guards zero half-life', () => { assert.equal(decay(0.8, 10, 0), 0.8); });",
  '```',
].join('\n');

const FAILING_TEST = GOOD.replace('Math.pow(0.5, elapsed / halfLife)', 'Math.pow(0.5, halfLife / elapsed) * 2');
const SYNTAX_ERROR = GOOD.replace('export function decay(confidence, elapsed, halfLife) {', 'export function decay(confidence, elapsed, halfLife {');
const FORBIDDEN = GOOD.replace('if (halfLife <= 0) return confidence;', "if (halfLife <= 0) return eval('confidence');");

const soul = () => ({
  emotion: { current: 'curiosity', intensity: 0.5 },
  psyche: { ego: { label: 'Ego', weight: 0.6 }, id: { label: 'Id', weight: 0.4 } },
  cycleCount: 3,
  selfModLog: [],
  neuralBus: [],
  mesh: null,
});

const unverifiedCount = (s: { selfModLog: Array<{ verified: boolean }> }) => s.selfModLog.filter((m) => !m.verified).length;

test('extracts fenced code and converts ES exports for the sandbox', () => {
  const blocks = extractCodeBlocks(GOOD);
  assert.equal(blocks.length, 2);
  const script = toSandboxScript(blocks[0].code);
  assert.deepEqual(script.exports, ['decay']);
  assert.match(script.code, /exports\.decay = decay;/);
});

test('verified is true only when produced code parses and its tests pass', async () => {
  const ok = await verifySelfModification(GOOD, { evaluator, now: 1 });
  assert.equal(ok.status, 'verified');
  assert.equal(ok.verified, true);
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.testsPassed, 2);

  const failing = await verifySelfModification(FAILING_TEST, { evaluator });
  assert.equal(failing.verified, false);
  assert.ok(failing.reasons.some((r) => r.startsWith('test-failed:')), failing.reasons.join());

  const syntax = await verifySelfModification(SYNTAX_ERROR, { evaluator });
  assert.equal(syntax.verified, false);
  assert.ok(syntax.reasons.some((r) => r.startsWith('error:parse')), syntax.reasons.join());

  const forbidden = await verifySelfModification(FORBIDDEN, { evaluator });
  assert.equal(forbidden.verified, false);
  assert.ok(forbidden.reasons.includes('forbidden-api:eval'));

  const prose = await verifySelfModification('I have decided to value honesty.', { evaluator });
  assert.equal(prose.status, 'no_code');
  assert.equal(prose.verified, false);

  const python = await verifySelfModification('```python\nprint(1)\n```', { evaluator });
  assert.equal(python.verified, false);
  assert.ok(python.reasons.includes('unsupported-language:python'));
});

test('applySelfModVerification only touches the matching entry', async () => {
  const log = [{ id: 'a', verified: false, verifiedAt: null }, { id: 'b', verified: false, verifiedAt: null }];
  const failed = await verifySelfModification(FAILING_TEST, { evaluator, now: 5 });
  const next = applySelfModVerification(log, 'b', failed);
  assert.equal(next[0], log[0]);
  assert.equal(next[1].verified, false);
  assert.equal(next[1].verifiedAt, null);
  assert.equal((next[1].verification as { status: string }).status, 'failed');
});

test('Genco verifier pass sets flags, records reasons and keeps the unverified count right', async () => {
  let s = genco.declareModification(soul(), 'I have decided to integrate decay', 'architectural_intent', null, GOOD);
  s = genco.declareModification(s, 'I have decided to integrate broken decay', 'architectural_intent', null, FAILING_TEST);
  s = genco.declareModification(s, 'I value honesty', 'value_change', null, 'I value honesty');
  const [good, bad, prose] = s.selfModLog;
  assert.equal(good.producesCode, true);
  assert.equal(good.verification.status, 'pending');
  assert.equal(prose.producesCode, false);
  assert.equal(unverifiedCount(s), 3);

  const goodBelief = s.mesh.bg.nodes[good.beliefId].confidence;
  const badBelief = s.mesh.bg.nodes[bad.beliefId].confidence;

  s = genco.verifyModification(s, good.id, await verifySelfModification(GOOD, { evaluator }));
  s = genco.verifyModification(s, bad.id, await verifySelfModification(FAILING_TEST, { evaluator }));

  const [g, b, p] = s.selfModLog;
  assert.equal(g.verified, true);
  assert.equal(typeof g.verifiedAt, 'number');
  assert.equal(b.verified, false);
  assert.equal(b.verifiedAt, null);
  assert.equal(b.verification.status, 'failed');
  assert.ok(b.verification.reasons.length > 0);
  assert.equal(p.verified, false);
  assert.equal(unverifiedCount(s), 2, 'failed and prose-only declarations stay unverified');

  assert.ok(s.mesh.bg.nodes[good.beliefId].confidence > goodBelief, 'verification confirms the belief');
  assert.ok(s.mesh.bg.nodes[bad.beliefId].confidence < badBelief, 'evaluator regression contradicts the belief');
  assert.equal(s.neuralBus.at(-1).event, 'self.modification_failed');
});

test('export lists verify; mixed or test-only fences never verify', async () => {
  const exportList = [
    '```js',
    'export { decay, half as halve };',
    'function decay(c, e, h) { return h <= 0 ? c : c * Math.pow(0.5, e / h); }',
    'const half = (c) => c / 2;',
    '```',
    '```js',
    "test('list export', () => { assert.equal(decay(0.8, 10, 10), 0.4); assert.equal(module.exports.halve(1), 0.5); });",
    '```',
  ].join('\n');
  const listed = await verifySelfModification(exportList, { evaluator });
  assert.equal(listed.verified, true, listed.reasons.join());
  assert.equal(listed.testsPassed, 1);

  const mixed = '```js\nexport function double(x) { return x * 2; }\ntest("doubles", () => {\n  assert.equal(double(2), 5);\n});\n```';
  const both = await verifySelfModification(mixed, { evaluator });
  assert.equal(both.verified, false);
  assert.ok(both.reasons.some((r) => r.startsWith('mixed-code-and-tests')), both.reasons.join());

  const testsOnly = await verifySelfModification('```js\ntest("trivially", () => { assert.ok(true); });\n```', { evaluator });
  assert.equal(testsOnly.verified, false);
  assert.ok(testsOnly.reasons.includes('only tests produced, no implementation'));

  const brokenTests = await verifySelfModification(exportList.replace("assert.equal(decay(0.8, 10, 10), 0.4);", "assert.equal(decay(0.8, 10, 10), 0.4;"), { evaluator });
  assert.equal(brokenTests.verified, false);
  assert.ok(brokenTests.reasons.some((r) => r.startsWith('error:tests-parse')), brokenTests.reasons.join());
});

test('test fences keep their fixtures; regex .test() helpers stay in implementation scope', async () => {
  const response = [
    '```js',
    'const isWord = (s) => /^(\\w+)$/.test(s);',
    '```',
    '```js',
    'export const tag = (s) => (isWord(s) ? `[${s}]` : s);',
    '```',
    '```js',
    "const input = 'hello';",
    "test('tags (single) words', () => { assert.equal(tag(input), '[hello]'); assert.equal(tag('a b'), 'a b'); });",
    '```',
  ].join('\n');
  const result = await verifySelfModification(response, { evaluator });
  assert.equal(result.verified, true, result.reasons.join());
  assert.equal(result.testsPassed, 1);

  const sameLine = response.replace("const input = 'hello';\ntest(", "const input = 'hello'; test(");
  assert.equal((await verifySelfModification(sameLine, { evaluator })).verified, true);

  const commented = response.replace('export const tag', '/*\ntest(tag) example\n*/\nexport const tag');
  const c = await verifySelfModification(commented, { evaluator });
  assert.equal(c.verified, true, c.reasons.join());
});
