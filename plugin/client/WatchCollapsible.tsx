import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { animateWebCollapseHeight, animateWebRevealHeight, stopWebHeightAnimation } from "./watchMotion";
import { ensureWatchCardStyles } from "./web";

/** Retains the outgoing region only for its exit animation. */
export function WatchCollapsible({
  open,
  keepMounted = false,
  animateOnMount = false,
  children,
}: {
  open: boolean;
  keepMounted?: boolean;
  animateOnMount?: boolean;
  children: ReactNode;
}) {
  const outerRef = useRef<unknown>(null);
  const prevOpenRef = useRef(animateOnMount ? false : open);
  const collapseTokenRef = useRef(0);
  const [rendered, setRendered] = useState(open);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles();
    return () => {
      collapseTokenRef.current += 1;
      stopWebHeightAnimation(outerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open) {
      collapseTokenRef.current += 1;
      setRendered(true);
      if (!wasOpen) animateWebRevealHeight(outerRef.current, { duration: 205, translateY: -4 });
    } else if (wasOpen) {
      const token = ++collapseTokenRef.current;
      const exit = keepMounted ? undefined : animateWebCollapseHeight(outerRef.current, { duration: 185 });
      if (!exit) {
        stopWebHeightAnimation(outerRef.current);
        setRendered(false);
      } else {
        void exit.then((finished) => {
          if (finished && collapseTokenRef.current === token && !prevOpenRef.current) {
            setRendered(false);
          }
        });
      }
    }
  }, [open, keepMounted]);

  useLayoutEffect(() => {
    if (!open && !rendered) {
      stopWebHeightAnimation(outerRef.current);
    }
  }, [open, rendered]);

  const visible = open || rendered;
  const mountInner = visible || keepMounted;

  // Keep the outer shell mounted as a zero-layout closed node so completing a
  // collapse never removes the measured direct child from its parent container
  // (preventing external DOM-removal collapse observers from cloning & replaying
  // a second collapse animation), while still unmounting inner children.
  return (
    <View
      ref={outerRef as never}
      testID={open ? "pw-collapse-open" : visible ? "pw-collapse-closing" : "pw-collapse-closed"}
      aria-hidden={!open || undefined}
      pointerEvents={open ? undefined : "none"}
      style={visible ? styles.outer : styles.closed}
    >
      {mountInner ? (
        <View testID="pw-collapse-inner" style={styles.inner}>
          {children}
        </View>
      ) : null}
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
