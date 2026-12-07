import { useEffect, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { ensureWatchCardStyles } from "./web";

/**
 * Shared single-commit expand/collapse region (KFL MOT-3/MOT-4/MOT-5).
 * Avoids multi-frame CSS height/grid-template-rows layout animation and delayed unmounts
 * that fight scroll anchoring and virtualized timeline ResizeObservers, eliminating collapse bounce.
 * Uses a compositor-only opacity fade-in on expand (honoring prefers-reduced-motion) and
 * an instant single-frame snap on collapse.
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
  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  if (!open) {
    if (!keepMounted) return null;
    return (
      <View
        testID="pw-collapse-closed"
        aria-hidden
        style={styles.closed}
      >
        <View testID="pw-collapse-inner" style={styles.inner}>
          {children}
        </View>
      </View>
    );
  }

  return (
    <View
      testID="pw-collapse-open"
      style={styles.outer}
    >
      <View testID="pw-collapse-inner" style={styles.inner}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  closed: {
    display: "none",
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
