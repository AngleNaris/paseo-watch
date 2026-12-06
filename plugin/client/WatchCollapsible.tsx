import { useEffect, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { ensureWatchCardStyles } from "./web";

/**
 * Shared reversible vertical expand/collapse region (KFL MOT-1/MOT-2/MOT-5).
 * Uses CSS grid-template-rows (0fr -> 1fr) + opacity on web with prefers-reduced-motion support.
 */
export function WatchCollapsible({
  open,
  keepMounted = false,
  children,
}: {
  open: boolean;
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const [everOpened, setEverOpened] = useState(open || keepMounted);
  const [visualOpen, setVisualOpen] = useState(open);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  useEffect(() => {
    if (open && !everOpened) {
      setEverOpened(true);
    }
  }, [open, everOpened]);

  useEffect(() => {
    if (Platform.OS !== "web") {
      setVisualOpen(open);
      return;
    }
    if (!open) {
      setVisualOpen(false);
      return;
    }
    if (!everOpened) return;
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
  }, [open, everOpened]);

  if (Platform.OS !== "web") {
    return open ? <View style={styles.nativeWrap}>{children}</View> : null;
  }

  if (!everOpened && !open) return null;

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
