import { createEvolutionEvaluator } from './evaluator';
import { ARCHETYPES, compileGenomeToComponent, evolveGenome, seedGenomeFromGoal, steerGenomeToArchetype } from './hyperna';
import { normalizeGenome } from './invariants';
import { clamp, createSeededRng } from './rng';
import type {
  EvolutionConfig,
  EvolutionSummary,
  EvolutionOptions,
  FreudianStack,
  Genome,
  Rng,
  SandboxResult,
  SandboxTelemetry,
} from './types';

export { DefaultEvolutionEvaluator } from './evaluator';

export const DEFAULT_DIVERSITY_FLOOR = 3;
export const DEFAULT_FITNESS_SHARING = 0.5;
export const DEFAULT_LINEAGE_SIZE = 3;

function evaluateFreudian(genome: Genome, telemetry: SandboxTelemetry, emotionIntensity: number): FreudianStack {
  const idDrive = clamp((genome.volatility * 0.55) + ((genome.units.E?.mutation || 0) * 0.25) + (emotionIntensity * 0.25));
  const egoControl = clamp((telemetry.performance * 0.35) + (telemetry.stability * 0.35) + (genome.coherence * 0.3));
  const superegoGuard = clamp((telemetry.safety * 0.45) + (telemetry.explainability * 0.35) + ((1 - genome.volatility) * 0.2));
  return { idDrive, egoControl, superegoGuard };
}

function scoreCandidate(f: FreudianStack, telemetry: SandboxTelemetry): number {
  return clamp(
    (f.idDrive * 0.2)
    + (f.egoControl * 0.4)
    + (f.superegoGuard * 0.4)
    + (telemetry.usability * 0.1),
  );
}

export function resolveDiversityFloor(config: Pick<EvolutionConfig, 'diversityFloor' | 'populationSize'>): number {
  const requested = Math.round(config.diversityFloor ?? DEFAULT_DIVERSITY_FLOOR);
  return Math.max(1, Math.min(requested, ARCHETYPES.length, config.populationSize));
}

export function countArchetypes(genomes: Genome[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const genome of genomes) counts[genome.archetype] = (counts[genome.archetype] ?? 0) + 1;
  return counts;
}

/** Fitness sharing: each candidate's score is divided by how crowded its archetype niche is. */
export function sharedFitness(result: SandboxResult, nicheSize: number, strength: number): number {
  return result.totalScore / (1 + Math.max(0, strength) * Math.max(0, nicheSize - 1));
}

/**
 * Picks survivors by shared fitness, after first reserving a slot for the champion of each of the
 * best `floor` niches so minority archetypes always get to reproduce. Reserved champions come first
 * and are kept even when they exceed `survivorCount`.
 */
export function selectSurvivors(results: SandboxResult[], survivorCount: number, floor: number, strength: number): SandboxResult[] {
  const counts = countArchetypes(results.map((r) => r.genome));
  const reserved = Math.min(floor, Object.keys(counts).length);
  const ranked = [...results].sort((a, b) =>
    sharedFitness(b, counts[b.genome.archetype], strength) - sharedFitness(a, counts[a.genome.archetype], strength));

  const picked: SandboxResult[] = [];
  const seenNiches = new Set<string>();
  for (const result of ranked) {
    if (picked.length >= reserved) break;
    if (seenNiches.has(result.genome.archetype)) continue;
    seenNiches.add(result.genome.archetype);
    picked.push(result);
  }
  for (const result of ranked) {
    if (picked.length >= survivorCount) break;
    if (!picked.includes(result)) picked.push(result);
  }
  return picked;
}

/**
 * Guarantees at least `floor` distinct archetypes by replacing members of the most crowded niche.
 * Missing niches are re-founded from their archived lineage when one exists, otherwise by steering
 * a crowded member into the missing archetype's region of trait space.
 */
export function enforceDiversityFloor(
  population: Genome[],
  floor: number,
  lineageArchive: Record<string, Genome[]>,
  config: Pick<EvolutionConfig, 'heresy' | 'emotionIntensity'>,
  rng: Rng,
): Genome[] {
  const next = [...population];
  const counts = countArchetypes(next);
  const missing = [
    ...ARCHETYPES.filter((a) => !counts[a] && lineageArchive[a]?.length),
    ...ARCHETYPES.filter((a) => !counts[a] && !lineageArchive[a]?.length),
  ];

  while (Object.keys(counts).length < floor && missing.length) {
    const target = missing.shift()!;
    const crowded = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (!crowded || crowded[1] < 2) break;
    const victimIdx = next.map((g) => g.archetype).lastIndexOf(crowded[0]);

    const ancestor = lineageArchive[target]?.[0];
    let founder = ancestor ? evolveGenome(ancestor, config.heresy * 0.5, config.emotionIntensity * 0.5, rng) : null;
    if (!founder || founder.archetype !== target) founder = steerGenomeToArchetype(ancestor ?? next[victimIdx], target, rng);
    if (founder.archetype !== target) continue;

    counts[crowded[0]] -= 1;
    counts[target] = 1;
    next[victimIdx] = founder;
  }
  return next;
}

export async function evolveOSFeature(
  goal: string,
  config: EvolutionConfig,
  onGeneration?: (generation: number, best: SandboxResult) => void,
  options: EvolutionOptions = {},
): Promise<EvolutionSummary> {
  const seed = config.seed ?? Date.now();
  const rng = options.rng ?? createSeededRng(seed);
  const evaluator = options.evaluator ?? createEvolutionEvaluator();
  const floor = resolveDiversityFloor(config);
  const sharing = config.fitnessSharing ?? DEFAULT_FITNESS_SHARING;
  const lineageSize = Math.max(1, Math.round(config.lineageSize ?? DEFAULT_LINEAGE_SIZE));
  const history: EvolutionSummary['history'] = [];
  const nicheChampions: Record<string, SandboxResult> = {};
  const lineageResults: Record<string, SandboxResult[]> = {};

  let population: Genome[] = Array.from({ length: config.populationSize }, () => seedGenomeFromGoal(goal, config.heresy, rng));
  population = enforceDiversityFloor(population, floor, {}, config, rng);
  let bestEver: SandboxResult | null = null;

  const survivorCount = Math.max(2, Math.floor(config.populationSize * clamp(config.survivorRatio, 0.1, 0.8)));

  for (let generation = 1; generation <= config.generations; generation++) {
    const results: SandboxResult[] = [];

    for (let candidateIndex = 0; candidateIndex < population.length; candidateIndex++) {
      const genome = population[candidateIndex];
      normalizeGenome(genome);

      const component = compileGenomeToComponent(genome, 'feature');
      const telemetry = await evaluator.evaluate(component, genome, { generation, candidateIndex, sandboxGB: config.sandboxGB, rng });
      const freudian = evaluateFreudian(genome, telemetry, config.emotionIntensity);
      const totalScore = scoreCandidate(freudian, telemetry);

      const result: SandboxResult = {
        genome,
        component,
        telemetry,
        freudian,
        totalScore,
        notes: [
          `id=${freudian.idDrive.toFixed(2)}`,
          `ego=${freudian.egoControl.toFixed(2)}`,
          `superego=${freudian.superegoGuard.toFixed(2)}`,
          `regressions=${telemetry.regressions.length}`,
        ],
      };

      if (!bestEver || result.totalScore > bestEver.totalScore) bestEver = result;
      const archetype = genome.archetype;
      if (!nicheChampions[archetype] || result.totalScore > nicheChampions[archetype].totalScore) nicheChampions[archetype] = result;
      lineageResults[archetype] = [...(lineageResults[archetype] ?? []), result]
        .sort((a, b) => b.totalScore - a.totalScore)
        .slice(0, lineageSize);
      results.push(result);
    }

    results.sort((a, b) => b.totalScore - a.totalScore);
    const best = results[0];
    const archetypeCounts = countArchetypes(population);
    history.push({
      generation,
      bestScore: best.totalScore,
      archetype: best.genome.archetype,
      distinctArchetypes: Object.keys(archetypeCounts).length,
      archetypeCounts,
    });
    onGeneration?.(generation, best);

    const survivors = selectSurvivors(results, survivorCount, floor, sharing).map((entry) => entry.genome);
    const reservedNiches = Math.min(floor, Object.keys(countArchetypes(results.map((r) => r.genome))).length);
    let nextPopulation: Genome[] = [];

    for (let i = 0; i < reservedNiches && nextPopulation.length < config.populationSize; i++) {
      nextPopulation.push(evolveGenome(survivors[i], config.heresy, config.emotionIntensity, rng));
    }

    while (nextPopulation.length < config.populationSize) {
      const parent = survivors[Math.floor(rng() * survivors.length)];
      const child = evolveGenome(parent, config.heresy, config.emotionIntensity, rng);
      nextPopulation.push(child);
    }

    if (rng() < 0.18) {
      const radicalIdx = Math.floor(rng() * nextPopulation.length);
      nextPopulation[radicalIdx] = evolveGenome(nextPopulation[radicalIdx], clamp(config.heresy * 1.3), 0.95, rng);
    }

    const lineageArchive = Object.fromEntries(
      Object.entries(lineageResults).map(([archetype, entries]) => [archetype, entries.map((e) => e.genome)]),
    );
    nextPopulation = enforceDiversityFloor(nextPopulation, floor, lineageArchive, config, rng);
    population = nextPopulation;
  }

  const lineages: EvolutionSummary['lineages'] = Object.fromEntries(
    Object.entries(lineageResults).map(([archetype, entries]) => [
      archetype,
      entries.map((e) => ({ signature: e.genome.signature, generation: e.genome.generation, totalScore: e.totalScore })),
    ]),
  );

  return { best: bestEver!, history, nicheChampions, lineages };
}
