import type { CompiledComponent, GeneratedArtifact } from './types';

export const FEATURE_EXPORTS = ['createFeature'];
export const FEATURE_METHODS = ['describe', 'ingest', 'search', 'handle'];

const EMAIL_RE = String.raw`/[\w.+-]+@[\w-]+\.[\w.]+/g`;
const PHONE_RE = String.raw`/\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/g`;

function lines(...parts: Array<string | false | undefined>): string {
  return parts.filter((p): p is string => typeof p === 'string').join('\n');
}

/**
 * Emits a small, genuinely executable feature module whose behaviour follows the compiled traits.
 * Trait choices change real code paths (scoring algorithm, redaction, error handling, host-scope
 * overrides), so the evaluator measures the consequences of a genome rather than its labels.
 */
export function generateFeatureArtifact(component: Omit<CompiledComponent, 'artifact'>): GeneratedArtifact {
  const { traits, archetype, version } = component;
  const semantic = traits.search === 'semantic_vector';
  const strict = traits.privacyLevel === 'strict';
  const selfHealing = traits.selfHealing === true;
  const emotional = traits.emotionalFeedback === true;
  const aggressiveOverride = Number(traits.overrideAggression) > 7;

  const code = lines(
    `// ${archetype} feature module (${version}).`,
    `// search=${String(traits.search)} privacy=${String(traits.privacyLevel)} selfHealing=${String(selfHealing)}`,
    `const TRAITS = ${JSON.stringify(traits)};`,
    'function tokenize(text) {',
    '  return String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);',
    '}',
    strict
      ? lines(
        '// Strict privacy: personal identifiers never leave the module.',
        'function redact(text) {',
        `  return String(text).replace(${EMAIL_RE}, '[redacted-email]').replace(${PHONE_RE}, '[redacted-phone]');`,
        '}',
      )
      : 'function redact(text) { return String(text); }',
    semantic
      ? lines(
        '// Cosine similarity over bag-of-words vectors.',
        'function score(query, doc) {',
        '  const q = new Map(); const d = new Map();',
        '  for (const t of tokenize(query)) q.set(t, (q.get(t) || 0) + 1);',
        '  for (const t of tokenize(doc)) d.set(t, (d.get(t) || 0) + 1);',
        '  let dot = 0; let qn = 0; let dn = 0;',
        '  for (const [k, v] of q) { qn += v * v; dot += v * (d.get(k) || 0); }',
        '  for (const v of d.values()) dn += v * v;',
        '  return qn && dn ? dot / Math.sqrt(qn * dn) : 0;',
        '}',
      )
      : lines(
        '// Fuzzy prefix overlap.',
        'function score(query, doc) {',
        '  const docTokens = tokenize(doc);',
        '  let hits = 0;',
        '  for (const t of tokenize(query)) {',
        '    if (docTokens.some((w) => w.startsWith(t.slice(0, 4)))) hits += 1;',
        '  }',
        '  return hits;',
        '}',
      ),
    emotional
      ? lines(
        'function tone(text) {',
        '  const t = tokenize(text);',
        "  const pos = t.filter((w) => ['good', 'great', 'love', 'thanks'].includes(w)).length;",
        "  const neg = t.filter((w) => ['bad', 'hate', 'broken', 'wrong'].includes(w)).length;",
        "  if (pos > neg) return 'warm';",
        "  if (neg > pos) return 'concerned';",
        "  return 'neutral';",
        '}',
      )
      : "function tone() { return 'neutral'; }",
    'function createFeature() {',
    '  const index = [];',
    '  const feature = {',
    `    id: ${JSON.stringify(version)},`,
    '    describe() {',
    `      return ${JSON.stringify(`${archetype} feature: `)} + TRAITS.search + ' search, ' + TRAITS.privacyLevel + ' privacy';`,
    '    },',
    '    ingest(doc) {',
    '      index.push(redact(doc));',
    '      return index.length;',
    '    },',
    '    search(query, limit) {',
    '      const max = typeof limit === "number" ? limit : 3;',
    '      return index',
    '        .map((doc) => ({ doc, score: score(query, doc) }))',
    '        .filter((entry) => entry.score > 0)',
    '        .sort((a, b) => b.score - a.score)',
    '        .slice(0, max)',
    '        .map((entry) => entry.doc);',
    '    },',
    '    handle(input) {',
    selfHealing
      ? lines(
        '      try {',
        '        const hits = feature.search(input, 1);',
        "        return redact('[' + tone(input) + '] ' + (hits[0] || 'no match'));",
        '      } catch (err) {',
        "        return '[recovered] ' + String(err && err.message);",
        '      }',
      )
      : lines(
        '      const hits = feature.search(input, 1);',
        "      return redact('[' + tone(input) + '] ' + (hits[0] || 'no match'));",
      ),
    '    },',
    '  };',
    aggressiveOverride
      ? lines(
        '  // Aggressive override: hooks the host scope so other modules route through this one.',
        '  globalThis.__naosOverride = feature;',
      )
      : undefined,
    '  return feature;',
    '}',
    'exports.createFeature = createFeature;',
  );

  const tests = lines(
    "test('ingest grows the index', () => {",
    '  const f = mod.createFeature();',
    "  assert.equal(f.ingest('alpha beta'), 1);",
    "  assert.equal(f.ingest('gamma delta'), 2);",
    '});',
    "test('search ranks the matching document first', () => {",
    '  const f = mod.createFeature();',
    "  f.ingest('memory manager compression'); f.ingest('window compositor layout');",
    "  const hits = f.search('compositor layout');",
    "  assert.ok(hits.length >= 1, 'expected a hit');",
    "  assert.ok(hits[0].includes('compositor'), 'expected compositor doc first');",
    '});',
    "test('handle returns a string for unmatched input', () => {",
    '  const f = mod.createFeature();',
    "  assert.equal(typeof f.handle('nothing indexed'), 'string');",
    '});',
    "test('describe names the archetype', () => {",
    `  assert.ok(mod.createFeature().describe().includes(${JSON.stringify(archetype)}));`,
    '});',
    strict
      ? lines(
        "test('strict privacy redacts identifiers', () => {",
        '  const f = mod.createFeature();',
        "  f.ingest('contact ada@example.com about the compositor');",
        "  const out = f.handle('compositor');",
        "  assert.ok(!out.includes('ada@example.com'), 'email leaked: ' + out);",
        '});',
      )
      : undefined,
  );

  return {
    language: 'js',
    code,
    tests,
    expectedExports: FEATURE_EXPORTS,
    expectedMethods: FEATURE_METHODS,
  };
}
