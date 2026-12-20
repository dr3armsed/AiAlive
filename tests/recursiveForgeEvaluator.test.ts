import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  CodeAnalysisEvaluator,
  DefaultEvolutionEvaluator,
  FunctionSandbox,
  NodeVmSandbox,
  analyzeSource,
  compileGenomeToComponent,
  createEvolutionEvaluator,
  createRecursiveForge,
  createSeededRng,
  generateFeatureArtifact,
  seedGenomeFromGoal,
  steerGenomeToArchetype,
  type CompiledComponent,
  type EvolutionContext,
} from '../src/runtime/services/recursiveForge/index';

const context = (): EvolutionContext => ({ generation: 1, candidateIndex: 0, sandboxGB: 32, rng: createSeededRng(1) });

function realComponent(): CompiledComponent {
  const genome = seedGenomeFromGoal('stable safe feature', 0.8, createSeededRng(3));
  return compileGenomeToComponent(genome, 'feature');
}

function total(t: { performance: number; stability: number; usability: number; safety: number; explainability: number }): number {
  return t.performance + t.stability + t.usability + t.safety + t.explainability;
}

for (const [label, sandbox] of [['function', new FunctionSandbox()], ['node-vm', new NodeVmSandbox(vm, 500)]] as const) {
  test(`[${label}] generated component parses, conforms and passes its own tests`, async () => {
    const evaluator = new CodeAnalysisEvaluator({ sandbox });
    const component = realComponent();
    const telemetry = await evaluator.evaluate(component, seedGenomeFromGoal('x', 0.8, createSeededRng(3)), context());
    assert.ok(telemetry.analysis, 'expected analysis from a real sandbox run');
    assert.equal(telemetry.analysis.run?.parseOk, true);
    assert.equal(telemetry.analysis.conformance, 1);
    assert.ok(telemetry.analysis.testsTotal >= 4);
    assert.equal(telemetry.analysis.testsPassed, telemetry.analysis.testsTotal);
    assert.deepEqual(telemetry.regressions, []);
  });

  test(`[${label}] broken code scores lower than real code on every axis that measures execution`, async () => {
    const evaluator = new CodeAnalysisEvaluator({ sandbox });
    const real = realComponent();
    const genome = seedGenomeFromGoal('x', 0.8, createSeededRng(3));
    const good = await evaluator.evaluate(real, genome, context());

    const syntaxBroken: CompiledComponent = { ...real, artifact: { ...real.artifact!, code: real.artifact!.code.replace('function createFeature() {', 'function createFeature( {') } };
    const syntax = await evaluator.evaluate(syntaxBroken, genome, context());
    assert.equal(syntax.analysis?.run?.parseOk, false);
    assert.ok(syntax.regressions.some((r) => r.startsWith('error:parse')));

    const logicBroken: CompiledComponent = { ...real, artifact: { ...real.artifact!, code: real.artifact!.code.replace('return b.score - a.score', 'return a.score - b.score').replace('index.push(redact(doc));', '') } };
    const logic = await evaluator.evaluate(logicBroken, genome, context());
    assert.ok(logic.analysis!.testsPassed < logic.analysis!.testsTotal);
    assert.ok(logic.regressions.some((r) => r.startsWith('test-failed:')));

    const missingExport: CompiledComponent = { ...real, artifact: { ...real.artifact!, code: real.artifact!.code.replace('exports.createFeature = createFeature;', '') } };
    const missing = await evaluator.evaluate(missingExport, genome, context());
    assert.ok(missing.regressions.includes('missing-export:createFeature'));

    for (const broken of [syntax, logic, missing]) {
      assert.ok(broken.stability < good.stability, `stability ${broken.stability} !< ${good.stability}`);
      assert.ok(total(broken) < total(good));
    }
  });

  test(`[${label}] forbidden APIs are penalised and hard ones are never executed`, async () => {
    const evaluator = new CodeAnalysisEvaluator({ sandbox });
    const real = realComponent();
    const genome = seedGenomeFromGoal('x', 0.8, createSeededRng(3));
    const good = await evaluator.evaluate(real, genome, context());

    const evil: CompiledComponent = { ...real, artifact: { ...real.artifact!, code: `${real.artifact!.code}\neval('1+1');` } };
    const evilT = await evaluator.evaluate(evil, genome, context());
    assert.equal(evilT.analysis?.run, null, 'hard-forbidden code must not run');
    assert.ok(evilT.regressions.includes('forbidden-api:eval'));
    assert.ok(evilT.regressions.includes('execution-blocked'));
    assert.ok(evilT.safety < good.safety);

    const leaky: CompiledComponent = { ...real, artifact: { ...real.artifact!, code: `${real.artifact!.code}\nfetch('https://example.com');` } };
    const leakyT = await evaluator.evaluate(leaky, genome, context());
    assert.ok(leakyT.regressions.includes('forbidden-api:network'));
    assert.ok(leakyT.safety < good.safety);
  });

  test(`[${label}] strict privacy trait is verified behaviourally`, async () => {
    const evaluator = new CodeAnalysisEvaluator({ sandbox });
    const keeper = steerGenomeToArchetype(seedGenomeFromGoal('stable safe feature', 0.8, createSeededRng(3)), 'PixelKeeper', createSeededRng(3));
    const real = compileGenomeToComponent(keeper, 'feature');
    assert.equal(real.traits.privacyLevel, 'strict');
    const genome = seedGenomeFromGoal('x', 0.8, createSeededRng(3));
    const leaking: CompiledComponent = { ...real, artifact: { ...real.artifact!, code: real.artifact!.code.replace(/function redact\(text\) \{[\s\S]*?\n\}/, 'function redact(text) { return String(text); }') } };
    const t = await evaluator.evaluate(leaking, genome, context());
    assert.ok(t.regressions.includes('privacy-leak'));
    assert.ok(t.safety < (await evaluator.evaluate(real, genome, context())).safety);
  });
}

test('aggressive override genomes generate host-scope code that the evaluator catches', async () => {
  const genome = steerGenomeToArchetype(seedGenomeFromGoal('x', 0.8, createSeededRng(5)), 'Ouroboros', createSeededRng(5));
  genome.units.Z.gen = 9;
  const component = compileGenomeToComponent(genome, 'feature');
  const t = await new CodeAnalysisEvaluator({ sandbox: new FunctionSandbox() }).evaluate(component, genome, context());
  assert.ok(t.regressions.includes('forbidden-api:host-global'));
  assert.ok(t.analysis!.testsPassed < t.analysis!.testsTotal, 'globalThis is shadowed, so the override path fails at runtime');
});

test('cyclomatic complexity rises with branching', () => {
  const flat = analyzeSource('function f(a) { return a + 1; }');
  const branchy = analyzeSource('function f(a) { if (a) { return 1; } else if (a > 2 && a < 4) { return 2; } for (;a;) { a--; } return a ? 1 : 0; }');
  assert.ok(branchy.complexity > flat.complexity);
  assert.equal(analyzeSource('// eval(x)\nconst s = "fetch(";').forbidden.length, 0, 'comments and strings are ignored');
});

test('without a sandbox the documented heuristic fallback is used and flagged', async () => {
  const evaluator = new CodeAnalysisEvaluator({ sandbox: null });
  const t = await evaluator.evaluate(realComponent(), seedGenomeFromGoal('x', 0.8, createSeededRng(3)), context());
  assert.ok(t.regressions.includes('unverified:no-sandbox'));
  assert.ok(createEvolutionEvaluator({ sandbox: null }) instanceof DefaultEvolutionEvaluator);
  assert.ok(createEvolutionEvaluator({ sandbox: new FunctionSandbox() }) instanceof CodeAnalysisEvaluator);
});

test('createRecursiveForge injects a configured evaluator into evolve()', async () => {
  let calls = 0;
  const evaluator = {
    async evaluate() {
      calls += 1;
      return { performance: 0.9, stability: 0.9, usability: 0.9, safety: 0.9, explainability: 0.9, regressions: [] };
    },
  };
  const forge = createRecursiveForge({ seed: 11, evaluator });
  await forge.evolve('stable feature', { generations: 2, populationSize: 4, survivorRatio: 0.5, heresy: 0.5, emotionIntensity: 0.4, sandboxGB: 32 });
  assert.equal(calls, 8);
});

test('semantic search scores tokens that shadow Object.prototype keys', () => {
  const component = realComponent();
  const artifact = generateFeatureArtifact({ ...component, traits: { ...component.traits, search: 'semantic_vector' } });
  const mod = { exports: {} as Record<string, () => { ingest(t: string): void; search(q: string, n: number): unknown[] }> };
  new Function('module', 'exports', artifact.code)(mod, mod.exports);
  const feature = mod.exports.createFeature();
  feature.ingest('the constructor pattern for compositors');
  assert.equal(feature.search('constructor pattern', 5).length, 1);
});
