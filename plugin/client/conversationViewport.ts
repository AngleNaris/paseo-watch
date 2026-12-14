import { Platform, type ScrollView, type TextInput } from "react-native";

// RN Web exposes either a scroll element or a ScrollView handle. Resolve it
// locally so a second host/pane can never steal the anchor or Enter handler.
interface AnchorNode {
  getBoundingClientRect(): { top: number; bottom: number };
  getAttribute(key: string): string | null;
}
interface Scroller extends AnchorNode {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  getScrollableNode?(): Scroller;
  querySelectorAll(selector: string): ArrayLike<AnchorNode>;
  querySelector(selector: string): AnchorNode | null;
}
export function webScroller(ref: ScrollView | null) {
  if (Platform.OS !== "web" || !ref) return;
  const handle = ref as unknown as Scroller;
  return handle.getScrollableNode?.() ?? handle;
}

export function anchor(ref: ScrollView | null) {
  const el = webScroller(ref);
  if (!el) return;
  const top = el.getBoundingClientRect().top;
  const visible = Array.from(el.querySelectorAll('[data-testid^="pw-chat-row-"]'))
    .find(row => row.getBoundingClientRect().bottom > top);
  if (!visible) return;
  const key = visible.getAttribute("data-testid");
  const y = visible.getBoundingClientRect().top;
  return () => {
    const row = el.querySelector('[data-testid="' + key + '"]');
    if (row) el.scrollTop += row.getBoundingClientRect().top - y;
  };
}

interface Key {
  key: string; keyCode: number; isComposing: boolean; shiftKey: boolean;
  preventDefault(): void;
}
export function bindSend(input: TextInput | null, send: () => void) {
  if (Platform.OS !== "web" || !input) return;
  const el = input as unknown as {
    addEventListener?(type: string, fn: (e: Key) => void): void;
    removeEventListener?(type: string, fn: (e: Key) => void): void;
  };
  function keydown(e: Key) {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send();
  }
  el.addEventListener?.("keydown", keydown);
  return () => el.removeEventListener?.("keydown", keydown);
}
