import { Platform } from "react-native";

interface MotionGlobal {
  getComputedStyle?(node: unknown): { opacity: string; transform: string };
  matchMedia?(query: string): { matches: boolean };
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
}

interface WebMotion {
  cancel?: () => void;
  finished?: Promise<unknown>;
}

interface WebAnimatableNode {
  scrollHeight?: number;
  offsetHeight?: number;
  getBoundingClientRect?: () => { height: number; width: number };
  animate?: (
    keyframes: Array<Record<string, string | number>>,
    options: { duration: number; easing: string; fill?: "none" | "forwards" | "backwards" | "both" },
  ) => WebMotion;
  getAnimations?: () => Array<{ cancel?: () => void }>;
}

const activeHeight = new WeakMap<WebAnimatableNode, WebMotion>();
const activeCollapse = new WeakSet<WebAnimatableNode>();

function stopHeight(el: WebAnimatableNode) {
  activeHeight.get(el)?.cancel?.();
  activeHeight.delete(el);
  activeCollapse.delete(el);
}

function playHeight(el: WebAnimatableNode, frames: Array<Record<string, string | number>>, duration: number, closing = false) {
  const animation = el.animate?.(frames, { duration, easing: closing ? EASE_IN_OUT : EASE_OUT, fill: closing ? "forwards" : "none" });
  if (!animation) return;
  activeHeight.set(el, animation);
  if (closing) activeCollapse.add(el);
  const finished = animation.finished?.then(() => {
    if (!closing && activeHeight.get(el) === animation) activeHeight.delete(el);
    return true;
  }, () => false);
  return finished;
}

function currentVisual(el: WebAnimatableNode) {
  const style = (globalThis as unknown as MotionGlobal).getComputedStyle?.(el);
  return {
    height: Math.max(0, el.getBoundingClientRect?.().height ?? el.offsetHeight ?? 0),
    opacity: style?.opacity ?? "1",
    transform: style?.transform ?? "none",
  };
}

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_IN_OUT = "cubic-bezier(0.4, 0, 0.2, 1)";

export function prefersReducedMotion(): boolean {
  if (Platform.OS !== "web") return false;
  try {
    const g = globalThis as unknown as MotionGlobal;
    return Boolean(g.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

function asAnimatable(node: unknown): WebAnimatableNode | null {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return null;
  const el = node as WebAnimatableNode;
  return typeof el.animate === "function" ? el : null;
}

/**
 * Exact-height reveal via WAAPI (fail-open: no fill-forwards so height/overflow
 * return to natural auto/visible as soon as the animation completes or cancels).
 */
export function animateWebRevealHeight(
  node: unknown,
  options?: { duration?: number; translateY?: number; scale?: number; layoutOnly?: boolean },
): void {
  const el = asAnimatable(node);
  if (!el) return;
  try {
    const from = activeHeight.has(el) ? currentVisual(el) : null;
    stopHeight(el);
    if (prefersReducedMotion()) return;
    const target = currentVisual(el);
    if (target.height <= 0) return;
    if (options?.layoutOnly) {
      playHeight(el, [{ height: `${from?.height ?? 0}px`, overflow: "hidden" }, { height: `${target.height}px`, overflow: "hidden" }], options.duration ?? 220);
      return;
    }
    playHeight(el, [
      { height: `${from?.height ?? 0}px`, opacity: from?.opacity ?? 0, overflow: "hidden",
        transform: from?.transform ?? `translate3d(0, ${options?.translateY ?? -6}px, 0) scale(${options?.scale ?? 1})` },
      { height: `${target.height}px`, opacity: 1, overflow: "hidden", transform: "none" },
    ], options?.duration ?? 220);
  } catch {
    stopHeight(el);
  }
}

/** Finish at zero until the owner removes the region, or a reversal cancels the fill. */
export function animateWebCollapseHeight(
  node: unknown,
  options?: { duration?: number; translateY?: number; scale?: number; fadeStop?: number; layoutOnly?: boolean },
): Promise<boolean> | undefined {
  const el = asAnimatable(node);
  if (!el) return;
  try {
    const from = currentVisual(el);
    stopHeight(el);
    if (prefersReducedMotion() || from.height <= 0) return;
    if (options?.layoutOnly) {
      return playHeight(el, [
        { height: `${from.height}px`, overflow: "hidden" },
        { height: "0px", overflow: "hidden" },
      ], options.duration ?? 200, true);
    }
    const end = { opacity: 0, overflow: "hidden",
      transform: `translate3d(0, ${options?.translateY ?? -4}px, 0) scale(${options?.scale ?? 1})` };
    return playHeight(el, [
      { height: `${from.height}px`, opacity: from.opacity, overflow: "hidden", transform: from.transform },
      { ...end, height: `${from.height}px`, offset: Math.max(0.25, Math.min(0.65, options?.fadeStop ?? 0.42)) },
      { ...end, height: "0px", marginTop: "0px", marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px" },
    ], options?.duration ?? 200, true);
  } catch {
    stopHeight(el);
  }
}

/**
 * Smooth in-place height interpolation between a pre-commit height and the new
 * committed layout height (fail-open: releases height/overflow automatically).
 */
export function animateWebHeightDelta(
  node: unknown,
  prevHeight: number,
  options?: { duration?: number },
): void {
  const el = asAnimatable(node);
  if (!el) return;
  try {
    if (prefersReducedMotion()) { stopHeight(el); return; }
    if (activeCollapse.has(el)) return;
    const start = activeHeight.has(el) ? currentVisual(el).height : prevHeight;
    stopHeight(el);
    const next = currentVisual(el).height;
    if (!Number.isFinite(start) || start <= 0 || next <= 0 || Math.abs(next - start) < 2) return;
    playHeight(el, [
      { height: `${start}px`, overflow: "hidden" },
      { height: `${next}px`, overflow: "hidden" },
    ], options?.duration ?? 210);
  } catch {
    stopHeight(el);
  }
}

export function measureWebHeight(node: unknown): number {
  if (Platform.OS !== "web" || !node || typeof node !== "object") return 0;
  const el = node as WebAnimatableNode;
  return Math.ceil(el.getBoundingClientRect?.().height || el.offsetHeight || 0);
}

export function scheduleWebFrame(cb: () => void): () => void {
  if (Platform.OS !== "web") {
    const timer = setTimeout(cb, 0);
    return () => clearTimeout(timer);
  }
  const g = globalThis as unknown as MotionGlobal;
  if (typeof g.requestAnimationFrame === "function") {
    let raf2 = 0;
    const raf1 = g.requestAnimationFrame(() => {
      if (typeof g.requestAnimationFrame === "function") {
        raf2 = g.requestAnimationFrame(cb);
      } else {
        cb();
      }
    });
    return () => {
      g.cancelAnimationFrame?.(raf1);
      if (raf2) g.cancelAnimationFrame?.(raf2);
    };
  }
  const timer = setTimeout(cb, 16);
  return () => clearTimeout(timer);
}
