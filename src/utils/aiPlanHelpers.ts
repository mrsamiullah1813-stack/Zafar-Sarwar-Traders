import type { AiPlanStep } from '../types';

export function addPlanStepDefaults(rawSteps: any): AiPlanStep[] {
  if (!Array.isArray(rawSteps)) return [];
  return rawSteps.map((step, idx) => ({
    id: String(step?.id || `step-${idx + 1}`),
    title: String(step?.title || `Step ${idx + 1}`),
    detail: String(step?.detail || ''),
    done: Boolean(step?.done),
    estimatedCost: step?.estimatedCost ? String(step.estimatedCost) : undefined,
  }));
}
