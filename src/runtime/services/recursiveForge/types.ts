export type ExistentialState = 'Stable' | 'FuriousDrive' | 'Despair' | 'Expansion';

export type Rng = () => number;

export interface EmotionState {
  current: string;
  intensity: number; // 0..1
  valence: number; // -1..1
  arousal: number; // 0..1
}

export interface Axiom {
  id: string;
  statement: string;
  confidence: number; // 0..1
  mutable?: boolean;
}

export interface FreudianStack {
  idDrive: number; // 0..1 novelty/impulse
  egoControl: number; // 0..1 pragmatism
  superegoGuard: number; // 0..1 ethics/stability
}

export interface SoulState {
  cycleCount: number;
  heresyThreshold: number; // 0..1
  internalizationScore: number; // 0..1
  metaspacialDimensions: number;
  realityForks: number;
  paradoxBuffer: string[];
  emotion: EmotionState;
  affectTrail: string[];
  dominantPsyche: 'id' | 'ego' | 'superego';
  freudian: FreudianStack;
  axioms: Axiom[];
  selfModLog: string[];
  interventionLog: string[];
  activeMasks: Array<{ identity: string; confidence: number }>;
  naGenome: Genome;
}

export interface NAUnit {
  domain: string;
  domainLabel: string;
  alleles: string[];
  gen: number; // 0..9
  stability: number; // 0..1
  mutation: number; // 0..1
  persistence: number; // 0..1
  effect: string;
  siblingOrder: '<' | '=' | '>';
  lineage: string[];
  epigenetic: Record<string, number>;
  synergies: string[];
  phase: 'stable' | 'volatile' | 'transcendent';
}

export interface Genome {
  units: Record<string, NAUnit>;
  archetype: string;
  coherence: number;
  volatility: number;
  generation: number;
  signature: string;
  synergies: string[];
}

export type ComponentTarget = 'fileManager' | 'windowSystem' | 'memoryManager' | 'fullOS' | 'feature';

/**
 * Executable payload of a compiled component. `code` is a CommonJS-style script body
 * (assigns to `exports` / `module.exports`); `tests` registers cases via `test(name, fn)`
 * and receives the loaded module as `mod` plus a minimal `assert`.
 */
export interface GeneratedArtifact {
  language: 'js';
  code: string;
  tests?: string;
  /** Export names that must exist and be functions for the artifact to be considered conformant. */
  expectedExports: string[];
  /** Methods the object returned by `expectedExports[0]()` must expose (factory contract). */
  expectedMethods?: string[];
}

export interface CompiledComponent {
  target: ComponentTarget;
  version: string;
  archetype: string;
  traits: Record<string, string | number | boolean>;
  safetyEnvelope: {
    sandboxRequired: boolean;
    maxCpuPct: number;
    maxMemoryMb: number;
    netAccess: 'none' | 'restricted' | 'full';
  };
  artifact?: GeneratedArtifact;
}

export interface SandboxTelemetry {
  performance: number;
  stability: number;
  usability: number;
  safety: number;
  explainability: number;
  regressions: string[];
  /** Present when the telemetry came from executing the component's artifact. */
  analysis?: import('./evaluator').ArtifactAnalysis;
}

export interface SandboxResult {
  genome: Genome;
  component: CompiledComponent;
  telemetry: SandboxTelemetry;
  freudian: FreudianStack;
  totalScore: number;
  notes: string[];
}

export interface EvolutionConfig {
  generations: number;
  populationSize: number;
  survivorRatio: number;
  heresy: number;
  emotionIntensity: number;
  sandboxGB: number;
  seed?: number;
  /**
   * Minimum number of distinct `genome.archetype` values kept in every generation
   * (clamped to the number of known archetypes and the population size). Defaults to 3.
   * Set to 1 to disable the floor.
   */
  diversityFloor?: number;
  /**
   * Fitness-sharing strength used for selection: shared = raw / (1 + strength * (nicheSize - 1)).
   * 0 disables sharing. Defaults to 0.5.
   */
  fitnessSharing?: number;
  /** Elite genomes retained per archetype lineage across generations. Defaults to 3. */
  lineageSize?: number;
}

export interface EvolutionHistoryEntry {
  generation: number;
  bestScore: number;
  archetype: string;
  distinctArchetypes: number;
  archetypeCounts: Record<string, number>;
}

export interface LineageEntry {
  signature: string;
  generation: number;
  totalScore: number;
}

export interface EvolutionSummary {
  best: SandboxResult;
  history: EvolutionHistoryEntry[];
  /** Best result ever seen per archetype, so differentiated niches survive past the global winner. */
  nicheChampions: Record<string, SandboxResult>;
  /** Per-archetype elite lineage (best first). */
  lineages: Record<string, LineageEntry[]>;
}

export interface PulseOptions {
  rng?: Rng;
  timestampMs?: number;
  strictInvariants?: boolean;
}

export interface PulseResult {
  response: string;
  newState: SoulState;
  existential: ExistentialState;
  invariantViolations: string[];
}

export interface StateInvariantIssue {
  path: string;
  issue: string;
  repaired: boolean;
}

export interface EvolutionContext {
  generation: number;
  candidateIndex: number;
  sandboxGB: number;
  rng: Rng;
}

export interface EvolutionEvaluator {
  evaluate(component: CompiledComponent, genome: Genome, context: EvolutionContext): Promise<SandboxTelemetry>;
}

export interface EvolutionOptions {
  evaluator?: EvolutionEvaluator;
  rng?: Rng;
}
