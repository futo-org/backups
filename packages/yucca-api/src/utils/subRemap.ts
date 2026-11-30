import { z } from 'zod';

export type SubMapping = { from: string; to: string };

export type SubRemapPlan = {
  updates: SubMapping[];
  alreadyRemapped: number;
  unused: number;
  unmapped: string[];
  conflicts: SubMapping[];
};

const subMappingsSchema = z
  .array(z.object({ from: z.string().min(1), to: z.string().min(1) }))
  .superRefine((mappings, context) => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const sub of mappings.flatMap(({ from, to }) => [from, to])) {
      if (seen.has(sub)) {
        duplicates.add(sub);
      }
      seen.add(sub);
    }
    if (duplicates.size > 0) {
      context.addIssue({ code: 'custom', message: `subs appear more than once: ${[...duplicates].join(', ')}` });
    }
  });

export const parseSubMappings = (input: unknown): SubMapping[] => subMappingsSchema.parse(input);

export const reverseSubMappings = (mappings: SubMapping[]): SubMapping[] =>
  mappings.map(({ from, to }) => ({ from: to, to: from }));

export const planSubRemap = (mappings: SubMapping[], existingSubs: string[]): SubRemapPlan => {
  const existing = new Set(existingSubs);
  const mapped = new Set(mappings.flatMap(({ from, to }) => [from, to]));
  const plan: SubRemapPlan = { updates: [], alreadyRemapped: 0, unused: 0, unmapped: [], conflicts: [] };

  for (const mapping of mappings) {
    const hasFrom = existing.has(mapping.from);
    const hasTo = existing.has(mapping.to);

    if (hasFrom && hasTo) {
      plan.conflicts.push(mapping);
    } else if (hasFrom) {
      plan.updates.push(mapping);
    } else if (hasTo) {
      plan.alreadyRemapped++;
    } else {
      plan.unused++;
    }
  }

  plan.unmapped = existingSubs.filter((sub) => !mapped.has(sub));

  return plan;
};

type SubStore = {
  getAllSubs(): Promise<string[]>;
  updateSub(from: string, to: string): Promise<void>;
};

const assertApplicable = (plan: SubRemapPlan, allowUnmapped: boolean) => {
  if (plan.conflicts.length > 0) {
    throw new Error(`${plan.conflicts.length} users exist under both subs of a mapping`);
  }

  if (plan.unmapped.length > 0 && !allowUnmapped) {
    throw new Error(`${plan.unmapped.length} users have no mapping; pass --allow-unmapped to proceed anyway`);
  }
};

export const remapSubs = async (
  store: SubStore,
  mappings: SubMapping[],
  { apply, allowUnmapped }: { apply: boolean; allowUnmapped: boolean },
): Promise<SubRemapPlan> => {
  const plan = planSubRemap(mappings, await store.getAllSubs());

  if (apply) {
    assertApplicable(plan, allowUnmapped);
    for (const { from, to } of plan.updates) {
      await store.updateSub(from, to);
    }
  }

  return plan;
};
