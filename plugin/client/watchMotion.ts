import { Platform } from "react-native";

interface MotionGlobal {
  matchMedia?(query: string): { matches: boolean };
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
}

export function prefersReducedMotion(): boolean {
  if (Platform.OS !== "web") return false;
  try {
    const g = globalThis as unknown as MotionGlobal;
    return Boolean(g.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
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
