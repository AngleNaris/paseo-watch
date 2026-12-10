import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { animateWebRevealHeight } from "./watchMotion";
import { ensureWatchCardStyles } from "./web";

/**
 * Shared single-commit expand/collapse region (KFL MOT-3/MOT-4/MOT-5).
 * Uses a fail-open exact-height WAAPI reveal on user expand (honoring prefers-reduced-motion)
 * with zero delayed unmounts or permanent height/overflow locks, preventing collapse bounce.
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
  const outerRef = useRef<unknown>(null);
  const prevOpenRef = useRef(open);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
  }, []);

  useLayoutEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (Platform.OS === "web" && open && !wasOpen) {
      animateWebRevealHeight(outerRef.current, { duration: 205, translateY: -4 });
    }
  }, [open]);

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
      ref={outerRef as never}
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
