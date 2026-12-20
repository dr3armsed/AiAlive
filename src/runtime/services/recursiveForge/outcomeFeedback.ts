import { clamp } from './rng';

/** Anything that can read and write a confidence for a belief id. */
export interface BeliefConfidenceStore {
  getConfidence(beliefId: string): number | undefined;
  setConfidence(beliefId: string, confidence: number): void;
}

export interface OutcomeOptions {
  /** Fraction of remaining headroom gained on confirmation. Default 0.15. */
  confirmRate?: number;
  /** Fraction of current confidence lost on contradiction. Default 0.3 (contradictions weigh more). */
  contradictRate?: number;
  floor?: number;
  ceiling?: number;
}

export interface OutcomeRecord {
  beliefId: string;
  confirmed: boolean;
  before: number;
  after: number;
  source: string;
  ts: number;
}

/** Confidence update for one observed outcome. Asymmetric: a contradiction costs more than a confirmation earns. */
export function adjustConfidence(confidence: number, confirmed: boolean, options: OutcomeOptions = {}): number {
  const floor = options.floor ?? 0.02;
  const ceiling = options.ceiling ?? 0.98;
  const next = confirmed
    ? confidence + (options.confirmRate ?? 0.15) * (1 - confidence)
    : confidence - (options.contradictRate ?? 0.3) * confidence;
  return clamp(next, floor, ceiling);
}

/**
 * Validates a belief against an observed outcome (user correction, evaluator regression, test result)
 * and writes the adjusted confidence back to the store. Returns null for unknown beliefs.
 */
export function recordOutcome(
  store: BeliefConfidenceStore,
  beliefId: string,
  confirmed: boolean,
  options: OutcomeOptions & { source?: string; now?: number } = {},
): OutcomeRecord | null {
  const before = store.getConfidence(beliefId);
  if (before === undefined) return null;
  const after = adjustConfidence(before, confirmed, options);
  store.setConfidence(beliefId, after);
  return { beliefId, confirmed, before, after, source: options.source ?? 'unspecified', ts: options.now ?? Date.now() };
}
