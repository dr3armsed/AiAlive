import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjustConfidence, createRecursiveForge, recordOutcome } from '../src/runtime/services/recursiveForge/index';
import { BeliefSystem } from '../src/cognition/beliefSystem';
// @ts-expect-error Genco is plain JSX without type declarations.
import { __gencoTesting as genco } from '../src/creationTypes/Codebase/Genco.jsx';

test('confirmation raises and contradiction lowers confidence, asymmetrically and bounded', () => {
  assert.ok(adjustConfidence(0.5, true) > 0.5);
  assert.ok(adjustConfidence(0.5, false) < 0.5);
  assert.ok(0.5 - adjustConfidence(0.5, false) > adjustConfidence(0.5, true) - 0.5);
  let c = 0.5;
  for (let i = 0; i < 100; i++) c = adjustConfidence(c, true);
  assert.ok(c <= 0.98);
  for (let i = 0; i < 100; i++) c = adjustConfidence(c, false);
  assert.ok(c >= 0.02);
});

test('recordOutcome returns null for unknown beliefs', () => {
  assert.equal(recordOutcome({ getConfidence: () => undefined, setConfidence: () => {} }, 'nope', true), null);
});

test('BeliefSystem.recordOutcome adjusts conviction', () => {
  const beliefs = new BeliefSystem();
  beliefs.addBelief('b1', 'the sky is green', 0.6, 'test');
  assert.ok(beliefs.recordOutcome('b1', false, 'user')!.conviction < 0.6);
  const before = beliefs.getBelief('b1')!.conviction;
  assert.ok(beliefs.recordOutcome('b1', true)!.conviction > before);
  assert.deepEqual(beliefs.getBelief('b1')!.evidence.slice(-2), ['contradicted:user', 'confirmed:outcome']);
  assert.equal(beliefs.recordOutcome('missing', true), undefined);
});

test('forge.recordOutcome updates mutable axioms only and keeps the soul state normalized', () => {
  const forge = createRecursiveForge({ seed: 7 });
  const mutable = forge.state.axioms.find((a) => a.mutable)!;
  const immutable = forge.state.axioms.find((a) => !a.mutable);
  const rec = forge.recordOutcome(mutable.id, false, { source: 'evaluator' })!;
  assert.ok(rec.after < rec.before);
  assert.equal(forge.state.axioms.find((a) => a.id === mutable.id)!.confidence, rec.after);
  if (immutable) assert.equal(forge.recordOutcome(immutable.id, false), null);
  const pulse = forge.pulse('does this still pulse?');
  assert.ok(pulse);
});

test('Genco recordOutcome propagates through the belief graph and credits the originating stance', () => {
  const bg = genco.createBeliefGraph();
  const mc = genco.createMetaCognition();
  const a = genco.bgFindOrCreate(bg, 'memory consolidation needs sleep', 'belief', 0.6, 's1');
  const b = genco.bgFindOrCreate(bg, 'idle cycles improve recall', 'belief', 0.6, 's1');
  genco.bgAddEdge(bg, a.id, b.id, 'supports');
  genco.mcObserveSession(mc, {
    replicaFindings: [
      { stance: 'skeptic', approach: 'empirical', dominantBelief: { belief: 'memory consolidation needs sleep', confidence: 0.8 } },
      { stance: 'dreamer', approach: 'lateral', dominantBelief: { belief: 'other', confidence: 0.7 } },
    ],
  });
  assert.equal(genco.mcBestStance(mc), 'skeptic');

  const mesh = { bg, metaCog: mc };
  const out = genco.recordOutcome(mesh, a.id, false, 'user');
  assert.ok(out.after < out.before);
  assert.ok(bg.nodes[b.id].confidence < 0.6, 'contradiction propagates to supported beliefs');
  assert.equal(bg.history[a.id].at(-1).outcome, 'contradicted');
  genco.recordOutcome(mesh, a.id, false, 'user');
  assert.ok(genco.mcOutcomeAccuracy(mc, 'stance', 'skeptic') < 0.5);
  assert.equal(genco.mcBestStance(mc), 'dreamer', 'repeatedly contradicted stance loses its lead');
  assert.equal(genco.recordOutcome(mesh, 'missing', true), null);
});

test('user corrections are detected at the start of a message and hit the latest self-mod', () => {
  assert.equal(genco.detectUserFeedback("No, that's not what happened"), false);
  assert.equal(genco.detectUserFeedback('Exactly right'), true);
  assert.equal(genco.detectUserFeedback('Tell me more about yes'), null);
  let s: any = {
    emotion: { current: 'calm', intensity: 0.3 }, psyche: { ego: { label: 'Ego', weight: 1 } }, cycleCount: 1, selfModLog: [], neuralBus: [], mesh: null,
  };
  s = genco.declareModification(s, 'I can now reason about time', 'capability_claim', null, 'I can now reason about time');
  const id = s.selfModLog[0].beliefId;
  const before = s.mesh.bg.nodes[id].confidence;
  s = genco.applyUserFeedbackToSelfMod(s, false);
  assert.ok(s.mesh.bg.nodes[id].confidence < before);
  assert.equal(s.selfModLog[0].userFeedback.confirmed, false);
  assert.equal(s.selfModLog[0].verified, false, 'user feedback never marks code as verified');
});
