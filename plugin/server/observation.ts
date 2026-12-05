import { createHash } from "node:crypto";
import { z } from "zod";

export const observationSchema = z.object({
  observedAt: z.string().optional(),
  status: z.string(),
  activeTurnId: z.string().nullable(),
  attentionTimestamp: z.string().nullable(),
  updatedAt: z.string().nullable(),
  generation: z.number().int().nonnegative(),
  completedGeneration: z.number().int().optional(),
  completedTurnId: z.string().nullable().optional(),
  completedAttentionTimestamp: z.string().nullable().optional(),
  eventTurnId: z.string().optional(),
  lastCompletedSignature: z.string().optional(),
  lastHandledEventKey: z.string().optional(),
  pendingCompletion: z.boolean().optional(),
  pendingTurnId: z.string().optional(),
  hookCompletion: z.boolean().optional(),
});
export type Observation = z.infer<typeof observationSchema>;
type AgentSample = { status: string; activeTurn?: { turnId?: string | null } | null;
  attentionTimestamp?: string | null; updatedAt?: string | null; requiresAttention?: boolean;
  attentionReason?: string | null; lastError?: string | null };

function newerTimestamp(next?: string | null, previous?: string | null) {
  return !!next && Number.isFinite(Date.parse(next)) &&
    (!previous || !Number.isFinite(Date.parse(previous)) || Date.parse(next) > Date.parse(previous));
}

export function observe(agent: AgentSample, previous?: Observation): Observation {
  const running = !!agent.activeTurn || agent.status === "running";
  const activeTurnId = agent.activeTurn?.turnId ?? null;
  const newRun = running && (!previous || previous.status !== "running" ||
    (!!activeTurnId && !!previous.activeTurnId && activeTurnId !== previous.activeTurnId));
  return { ...previous, status: running ? "running" : agent.status, activeTurnId,
    ...(newRun ? { pendingCompletion: false, pendingTurnId: undefined } : {}),
    attentionTimestamp: newerTimestamp(previous?.attentionTimestamp, agent.attentionTimestamp)
      ? previous!.attentionTimestamp : agent.attentionTimestamp ?? previous?.attentionTimestamp ?? null,
    updatedAt: agent.updatedAt ?? null,
    generation: (previous?.generation ?? 0) + (newRun ? 1 : 0) };
}

export function needsCompletion(agent: AgentSample, previous: Observation | undefined, hostLastSeen?: string) {
  if (agent.activeTurn || agent.status === "running") return false;
  if (previous?.status === "running" || previous?.pendingCompletion) return true;
  const attention = agent.requiresAttention && agent.attentionReason !== "permission";
  if (!previous) {
    // An unknown conversation on a known host may have completed entirely while offline.
    return !!(attention && hostLastSeen && agent.attentionTimestamp &&
      Date.parse(agent.attentionTimestamp) > Date.parse(hostLastSeen));
  }
  return !!attention && (newerTimestamp(agent.attentionTimestamp, previous.attentionTimestamp) ||
    (!!previous.lastCompletedSignature && newerTimestamp(agent.updatedAt, previous.updatedAt)));
}

export function completionIdentity(current: Observation, turnId: string | null | undefined, text: string, aliasHookCompletion = false) {
  const hash = createHash("sha256").update(text).digest("hex");
  const signature = JSON.stringify([turnId ?? null, current.attentionTimestamp, hash]);
  const newRun = current.completedGeneration !== current.generation;
  const sameOutput = current.lastCompletedSignature === JSON.stringify([
    current.completedTurnId ?? null, current.completedAttentionTimestamp, hash]);
  // Hooks and snapshots can disagree about whether the daemon supplied a turn ID.
  // Reuse the delivered identity only within the same observed run and attention state.
  if (!newRun && current.eventTurnId && (signature === current.lastCompletedSignature ||
      (aliasHookCompletion && (!turnId || turnId === current.completedTurnId)) ||
      (!turnId && sameOutput && current.completedAttentionTimestamp === current.attentionTimestamp))) {
    return { turnId: current.eventTurnId, signature };
  }
  const repeatedTurn = turnId && turnId === current.completedTurnId;
  const freshAttention = current.attentionTimestamp && current.attentionTimestamp !== current.completedAttentionTimestamp;
  const identity = turnId && !repeatedTurn ? turnId :
    freshAttention ? `watch-attention:${current.attentionTimestamp}` :
    !newRun && !sameOutput ? `watch-output:${current.generation}:${hash}` :
    current.generation ? `watch-run:${current.generation}` : turnId || undefined;
  return { turnId: identity, signature };
}

export function completedObservation(current: Observation, turnId: string | null | undefined,
  identity: ReturnType<typeof completionIdentity>, eventKey: string): Observation {
  return { ...current, completedGeneration: current.generation, completedTurnId: turnId ?? null,
    completedAttentionTimestamp: current.attentionTimestamp,
    eventTurnId: identity.turnId, lastCompletedSignature: identity.signature, lastHandledEventKey: eventKey,
    pendingCompletion: false, pendingTurnId: undefined, hookCompletion: false };
}

export function expectedCompletionTurn(previous?: Observation) {
  return previous?.pendingTurnId ?? (previous?.status === "running" ? previous.activeTurnId ?? undefined : undefined);
}
