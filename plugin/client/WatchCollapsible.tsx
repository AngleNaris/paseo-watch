import { useEffect, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { ensureWatchCardStyles } from "./web";

/**
 * Shared reversible vertical expand/collapse region (KFL MOT-1/MOT-2/MOT-5).
 * Uses CSS grid-template-rows (0fr -> 1fr) + opacity on web with prefers-reduced-motion support.
 */
const COLLAPSE_UNMOUNT_MS = 220;

export function WatchCollapsible({
  open,
  keepMounted = false,
  children,
}: {
  open: boolean;
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open || keepMounted);
  const [visualOpen, setVisualOpen] = useState(open);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  useEffect(() => {
    if (open || keepMounted) {
      setMounted(true);
    }
  }, [open, keepMounted]);

  useEffect(() => {
    if (Platform.OS !== "web") {
      setVisualOpen(open);
      return;
    }
    if (!open) {
      setVisualOpen(false);
      if (keepMounted || !mounted) return;
      // Unmount collapsed subtrees after the 200ms CSS transition so heavy media Blobs/URLs are revoked.
      const timer = setTimeout(() => {
        setMounted(false);
      }, COLLAPSE_UNMOUNT_MS);
      return () => clearTimeout(timer);
    }
    if (!mounted) return;
    if (typeof requestAnimationFrame !== "function") {
      setVisualOpen(true);
      return;
    }
    let cancelled = false;
    const id = requestAnimationFrame(() => {
      if (!cancelled) setVisualOpen(true);
    });
    return () => {
      cancelled = true;
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
    };
  }, [open, keepMounted, mounted]);

  if (Platform.OS !== "web") {
    return open ? <View style={styles.nativeWrap}>{children}</View> : null;
  }

  if (!mounted && !open) return null;

  return (
    <View
      testID={visualOpen ? "pw-collapse-open" : "pw-collapse-closed"}
      aria-hidden={!visualOpen}
      style={styles.outer}
    >
      <View testID="pw-collapse-inner" style={styles.inner}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  nativeWrap: {
    minWidth: 0,
    maxWidth: "100%",
  },
  outer: {
    minWidth: 0,
    maxWidth: "100%",
  },
  inner: {
    minWidth: 0,
    maxWidth: "100%",
  },
});
