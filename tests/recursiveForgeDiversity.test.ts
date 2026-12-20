import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARCHETYPES,
  FunctionSandbox,
  CodeAnalysisEvaluator,
  createSeededRng,
  enforceDiversityFloor,
  evolveOSFeature,
  seedGenomeFromGoal,
  selectSurvivors,
  steerGenomeToArchetype,
  type EvolutionConfig,
  type EvolutionEvaluator,
} from '../src/runtime/services/recursiveForge/index';

/** Rewards a single archetype overwhelmingly: the worst case for flattening. */
const monocultureEvaluator = (favoured: string): EvolutionEvaluator => ({
  async evaluate(component) {
    const v = component.archetype === favoured ? 1 : 0.05;
    return { performance: v, stability: v, usability: v, safety: v, explainability: v, regressions: [] };
  },
});

const base: EvolutionConfig = { generations: 25, populationSize: 12, survivorRatio: 0.3, heresy: 0.4, emotionIntensity: 0.3, sandboxGB: 32, seed: 1234 };

test('diversity floor prevents single-archetype collapse over N generations', async () => {
  const summary = await evolveOSFeature('stable reliable safe feature', { ...base, diversityFloor: 3 }, undefined, { evaluator: monocultureEvaluator('PixelKeeper') });
  assert.equal(summary.history.length, base.generations);
  for (const entry of summary.history) {
    assert.ok(entry.distinctArchetypes >= 3, `generation ${entry.generation} collapsed to ${JSON.stringify(entry.archetypeCounts)}`);
  }
  assert.ok(Object.keys(summary.nicheChampions).length >= 3);
  assert.ok(Object.keys(summary.lineages).length >= 3);
});

test('without the floor and fitness sharing the same pressure flattens the population', async () => {
  const summary = await evolveOSFeature('stable reliable safe feature', { ...base, diversityFloor: 1, fitnessSharing: 0 }, undefined, { evaluator: monocultureEvaluator('PixelKeeper') });
  const late = summary.history.slice(-5);
  assert.ok(late.some((e) => e.distinctArchetypes < 3), `expected collapse, got ${late.map((e) => e.distinctArchetypes).join(',')}`);
});

test('diversity floor holds with the real code evaluator and stays deterministic for a seed', async () => {
  const run = () => evolveOSFeature('creative fast feature', { ...base, generations: 6, populationSize: 8, diversityFloor: 4 }, undefined, {
    evaluator: new CodeAnalysisEvaluator({ sandbox: new FunctionSandbox() }),
  });
  const [a, b] = [await run(), await run()];
  for (const entry of a.history) assert.ok(entry.distinctArchetypes >= 4);
  assert.deepEqual(a.history, b.history);
  assert.equal(a.best.genome.signature, b.best.genome.signature);
});

test('every archetype can be re-founded by steering', () => {
  const seed = seedGenomeFromGoal('anything', 0.8, createSeededRng(9));
  for (const archetype of ARCHETYPES) {
    assert.equal(steerGenomeToArchetype(seed, archetype, createSeededRng(9)).archetype, archetype);
  }
});

test('enforceDiversityFloor replaces only over-represented members', () => {
  const rng = createSeededRng(2);
  const seed = steerGenomeToArchetype(seedGenomeFromGoal('x', 0.8, rng), 'EmergentHybrid', rng);
  const pop = Array.from({ length: 6 }, () => structuredClone(seed));
  const next = enforceDiversityFloor(pop, 4, {}, { heresy: 0.5, emotionIntensity: 0.5 }, rng);
  assert.equal(new Set(next.map((g) => g.archetype)).size, 4);
  assert.equal(next.filter((g) => g.archetype === 'EmergentHybrid').length, 3);
});

test('reserved niches survive even when the survivor quota is smaller than the floor', async () => {
  const results = ['PixelKeeper', 'PixelKeeper', 'Ouroboros', 'ArchitectSage'].map((archetype, i) => ({
    genome: steerGenomeToArchetype(seedGenomeFromGoal('x', 0.5, createSeededRng(i + 1)), archetype as (typeof ARCHETYPES)[number]),
    totalScore: 1 - i * 0.1,
  })) as unknown as Parameters<typeof selectSurvivors>[0];
  const picked = selectSurvivors(results, 2, 3, 0.5);
  assert.equal(new Set(picked.map((r) => r.genome.archetype)).size, 3);

  const small = await evolveOSFeature('stable reliable safe feature', { ...base, populationSize: 4, survivorRatio: 0.5, diversityFloor: 3 }, undefined, { evaluator: monocultureEvaluator('PixelKeeper') });
  for (const entry of small.history) assert.ok(entry.distinctArchetypes >= 3);
});
