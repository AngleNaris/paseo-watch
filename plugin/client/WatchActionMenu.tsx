import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { IconTooltipButton } from "./IconTooltipButton";

type MenuNode = {
  contains?(node: unknown): boolean;
  querySelector?(selector: string): { focus?(options?: { preventScroll?: boolean }): void } | null;
};

/** Non-modal overflow: logical tab order on all platforms, Escape and outside dismissal on web. */
export function WatchActionMenu({ theme, label, size, hideTooltip = false, onDismiss, children }: {
  theme: PluginTheme;
  label: string;
  size: number;
  hideTooltip?: boolean;
  onDismiss?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<MenuNode | null>(null);
  const bodyRef = useRef<MenuNode | null>(null);
  const id = useId();
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const close = () => {
    setOpen(false);
    dismissRef.current?.();
    rootRef.current?.querySelector?.('[data-testid="pw-overflow-trigger"]')?.focus?.({ preventScroll: true });
  };

  useEffect(() => {
    if (!open || Platform.OS !== "web") return;
    const target = globalThis as unknown as {
      addEventListener(type: string, fn: (e: { key?: string; target?: unknown; preventDefault?(): void }) => void): void;
      removeEventListener(type: string, fn: (e: { key?: string; target?: unknown; preventDefault?(): void }) => void): void;
    };
    bodyRef.current?.querySelector?.('button:not(:disabled), [role="button"]')?.focus?.({ preventScroll: true });
    const pointer: Parameters<typeof target.addEventListener>[1] = (e) => {
      if (!rootRef.current?.contains?.(e.target)) { setOpen(false); dismissRef.current?.(); }
    };
    const key: Parameters<typeof target.addEventListener>[1] = (e) => {
      if (e.key !== "Escape" || !rootRef.current?.contains?.(e.target)) return;
      e.preventDefault?.();
      close();
    };
    target.addEventListener("pointerdown", pointer);
    target.addEventListener("focusin", pointer);
    target.addEventListener("keydown", key);
    return () => {
      target.removeEventListener("pointerdown", pointer);
      target.removeEventListener("focusin", pointer);
      target.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <View ref={rootRef as never} style={[styles.anchor, open && styles.open]}>
      <IconTooltipButton theme={theme} icon="MoreHorizontal" tooltip={label} size={size}
        testID="pw-overflow-trigger" expanded={open} controls={id} hideTooltip={open || hideTooltip} onPress={() => open ? close() : setOpen(true)} />
      {open ? <View ref={bodyRef as never} nativeID={id} accessibilityLabel={label}
        testID="pw-overflow-menu" style={[styles.panel, {
          backgroundColor: theme.colors.surface1, borderColor: theme.colors.border,
        }]}>{children(close)}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: "relative" },
  open: { zIndex: 40 },
  panel: { position: "absolute", top: "100%", marginTop: 4, right: 0, width: 210, borderWidth: 1, padding: 6, gap: 4 },
});
