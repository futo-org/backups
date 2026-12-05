export const toRunsDraft = (remainingRuns: number) =>
  remainingRuns || undefined;

export const nextRunsDraft = (
  draft: number | undefined,
  synced: number | undefined,
  remainingRuns: number,
) => (draft === synced ? toRunsDraft(remainingRuns) : draft);

export const supportRunChoices = [0, 1, 3, 5, 10, 20];

// The dropdown choices, plus the current count when it isn't one of them (e.g. 2 runs left after 3 were set).
export const supportRunOptions = (current: number | undefined, max: number) =>
  [
    ...new Set([
      ...supportRunChoices.filter((runs) => runs <= max),
      current ?? 0,
    ]),
  ]
    .filter((runs) => runs >= 0 && runs <= max)
    .toSorted((a, b) => a - b);
