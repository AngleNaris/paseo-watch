// In the native stream a plugin replacement keeps the source turnId, but
// loses its user/agent-message trigger kind. Across a missing ID that kind
// is the only boundary between the previous final answer and the next run.
export function canReplaceNativeTrigger(
  page: { entries: readonly { turnId?: string | null }[]; hasOlder: boolean },
  index: number,
) {
  if (index === 0) return page.hasOlder === false;
  return Boolean(page.entries[index - 1]?.turnId && page.entries[index]?.turnId);
}

export const NATIVE_TURN_WINDOW = 160;
