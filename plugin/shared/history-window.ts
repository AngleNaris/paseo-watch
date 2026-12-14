export const BOT_MESSAGE_LIMIT = 100;
export const THREAD_PAGE = 64;
export const THREAD_WINDOW = THREAD_PAGE * 2;

// While looking back, keep the older edge so its next cursor stays valid.
// Refresh replaces the window with the live tail. Never slice a message or a media fence.
export function threadWindow<T extends { messageId: string }>(current: T[], page: T[], older: boolean) {
  if (!older) return page.slice(-THREAD_WINDOW);
  const seen = new Set(current.map(item => item.messageId));
  const added = page.filter(item => {
    if (seen.has(item.messageId)) return false;
    seen.add(item.messageId);
    return true;
  });
  return [...added, ...current].slice(0, THREAD_WINDOW);
}
