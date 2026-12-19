interface HistoryItem {
  type: string;
  phase?: string;
  outputDeferred?: boolean;
  delivery?: unknown;
  moderation?: { moderated?: boolean; display?: unknown } | null;
}

// thread/items/list can mark output as deferred on the entry, not just the item.
// Project before either consumer extracts text (including archive content blocks).
export function desktopHistoryItem({ item, outputDeferred }: { item: HistoryItem; outputDeferred?: boolean }) {
  if (item.type !== 'agentMessage' || item.phase !== 'final_answer') return item;

  const { moderation } = item;
  // Even "show" can require desktop-only annotations or trusted-contact checks.
  const desktopOnly = outputDeferred === true || item.outputDeferred === true ||
    item.delivery != null ||
    (moderation != null && (moderation.moderated !== false || moderation.display != null));
  if (!desktopOnly) return item;

  // Whitelist the output fields so no alternate representation of the answer survives.
  return { type: item.type, phase: item.phase, text: '这条答复需要在 Codex 桌面查看。' };
}
