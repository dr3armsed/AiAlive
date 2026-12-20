import { createInitialSoulState, runCognitivePulse } from './cognitivePulse';
import { evolveOSFeature } from './evolution';
import { normalizeSoulState } from './invariants';
import { compileGenomeToComponent, seedGenomeFromGoal } from './hyperna';
import { recordOutcome, type OutcomeOptions, type OutcomeRecord } from './outcomeFeedback';
import { createSeededRng } from './rng';
import type {
  EvolutionConfig,
  EvolutionEvaluator,
  EvolutionOptions,
  EvolutionSummary,
  PulseOptions,
  PulseResult,
  Rng,
  SoulState,
} from './types';

export * from './types';
export * from './rng';
export * from './invariants';
export * from './hyperna';
export * from './cognitivePulse';
export * from './evolution';
export * from './evaluator';
export * from './sandbox';
export * from './codegen';
export * from './outcomeFeedback';
export * from './selfModVerifier';

export interface RecursiveForge {
  readonly state: SoulState;
  pulse(input: string, options?: PulseOptions): PulseResult;
  evolve(goal: string, config: EvolutionConfig, options?: EvolutionOptions): Promise<EvolutionSummary>;
  /** Confirms or contradicts an axiom; immutable axioms are never adjusted. */
  recordOutcome(axiomId: string, confirmed: boolean, options?: OutcomeOptions & { source?: string }): OutcomeRecord | null;
}

export interface RecursiveForgeConfig {
  goal?: string;
  seed?: number;
  rng?: Rng;
  /** Default evaluator for `evolve()`; per-call `EvolutionOptions.evaluator` takes precedence. */
  evaluator?: EvolutionEvaluator;
}

export function createRecursiveForge(config: RecursiveForgeConfig = {}): RecursiveForge {
  const goal = config.goal ?? 'Build a safe and adaptive feature';
  const seed = config.seed ?? Date.now();
  const rng = config.rng ?? createSeededRng(seed);

  let state = createInitialSoulState(seedGenomeFromGoal(goal, 0.8, rng));
  normalizeSoulState(state);

  return {
    get state() {
      return state;
    },
    pulse(input: string, options: PulseOptions = {}): PulseResult {
      const result = runCognitivePulse(input, state, { ...options, rng: options.rng ?? rng });
      state = result.newState;
      return result;
    },
    async evolve(evolutionGoal: string, evolutionConfig: EvolutionConfig, options: EvolutionOptions = {}): Promise<EvolutionSummary> {
      const summary = await evolveOSFeature(evolutionGoal, evolutionConfig, undefined, {
        ...options,
        evaluator: options.evaluator ?? config.evaluator,
        rng: options.rng ?? rng,
      });
      state.naGenome = summary.best.genome;
      state.activeMasks = [
        ...state.activeMasks.slice(-5),
        { identity: summary.best.genome.archetype, confidence: summary.best.totalScore },
      ];
      normalizeSoulState(state);
      return summary;
    },
    recordOutcome(axiomId: string, confirmed: boolean, options: OutcomeOptions & { source?: string } = {}): OutcomeRecord | null {
      const record = recordOutcome({
        getConfidence: (id) => state.axioms.find((a) => a.id === id && a.mutable)?.confidence,
        setConfidence: (id, confidence) => {
          state.axioms = state.axioms.map((a) => (a.id === id ? { ...a, confidence } : a));
        },
      }, axiomId, confirmed, options);
      if (record) {
        state.interventionLog.push(`[OUTCOME] ${axiomId} ${confirmed ? 'confirmed' : 'contradicted'} (${record.source}) ${record.before.toFixed(2)} -> ${record.after.toFixed(2)}`);
        normalizeSoulState(state);
      }
      return record;
    },
  };
}

export function runRecursiveForgeScenario(input: {
  initialGoal: string;
  pulses: string[];
  evolutionGoal: string;
  config: EvolutionConfig;
  seed?: number;
  evaluator?: EvolutionEvaluator;
}) {
  const forge = createRecursiveForge({ goal: input.initialGoal, seed: input.seed, evaluator: input.evaluator });
  const pulseTelemetry = input.pulses.map((message) => forge.pulse(message));

  return {
    pulseTelemetry,
    evolve: forge.evolve(input.evolutionGoal, input.config),
    compileCurrent: () => compileGenomeToComponent(forge.state.naGenome, 'feature'),
  };
}
