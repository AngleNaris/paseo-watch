import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ensureWatchCardStyles } from "./web";

interface TooltipNode {
  style: Record<string, string>;
  textContent: string;
  isConnected?: boolean;
  setAttribute(name: string, value: string): void;
  getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number; height: number };
  remove(): void;
}

type TooltipGlobal = {
  innerWidth: number;
  innerHeight: number;
  document?: { body: { appendChild(node: TooltipNode): void }; createElement(tag: string): TooltipNode };
  addEventListener(type: string, listener: () => void, options?: boolean | { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: () => void, capture?: boolean): void;
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
};

const WEB_BUTTON_STYLE =
  Platform.OS === "web"
    ? ({
        display: "flex",
        boxSizing: "border-box",
        padding: 0,
        margin: 0,
        lineHeight: 0,
        outlineStyle: "none",
        outlineWidth: 0,
        boxShadow: "none",
        cursor: "pointer",
      } as unknown as ViewStyle)
    : undefined;

const WEB_BUTTON_DISABLED_STYLE =
  Platform.OS === "web"
    ? ({ cursor: "default" } as unknown as ViewStyle)
    : undefined;

const WEB_ICON_SLOT_STYLE =
  Platform.OS === "web"
    ? ({
        display: "flex",
        lineHeight: 0,
      } as unknown as ViewStyle)
    : undefined;

export interface IconTooltipButtonProps {
  theme: PluginTheme;
  icon: string;
  tooltip: string;
  onPress: () => void;
  testID?: string;
  expanded?: boolean;
  controls?: string;
  disabled?: boolean;
  loading?: boolean;
  size?: number;
  iconSize?: number;
  iconColor?: string;
  backgroundColor?: string;
  borderColor?: string;
  placement?: "bottom" | "top";
  align?: "right" | "left" | "center";
  hideTooltip?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Shared KFL icon-only button with instant hover & keyboard-focus tooltip (MIN-5, ICO-2, INT-5, INT-10).
 */
export function IconTooltipButton({
  theme,
  icon,
  tooltip,
  onPress,
  testID,
  expanded,
  controls,
  disabled = false,
  loading = false,
  size = 28,
  iconSize = 14,
  iconColor,
  backgroundColor,
  borderColor,
  placement = "bottom",
  align = "right",
  hideTooltip = false,
  style,
}: IconTooltipButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const anchorRef = useRef<TooltipNode | null>(null);
  const useBodyTooltip = Platform.OS === "web" && Boolean((globalThis as unknown as TooltipGlobal).document?.body);

  useEffect(() => {
    if (Platform.OS === "web") ensureWatchCardStyles(theme.colors);
  }, [theme.colors]);

  const showTip = !hideTooltip && (hovered || focused);
  useLayoutEffect(() => {
    const g = globalThis as unknown as TooltipGlobal;
    const doc = g.document;
    const anchor = anchorRef.current;
    if (!useBodyTooltip || !showTip || !doc || !anchor) return;
    const box = doc.createElement("div");
    box.setAttribute("data-testid", "pw-tooltip-box");
    box.setAttribute("aria-hidden", "true");
    box.textContent = tooltip;
    Object.assign(box.style, {
      position: "fixed", pointerEvents: "none", zIndex: "99998", boxSizing: "border-box",
      maxWidth: "min(260px, calc(100vw - 16px))", padding: "4px 8px", overflowWrap: "anywhere",
      font: "500 12px/16px system-ui", color: theme.colors.foreground,
      backgroundColor: theme.colors.surface2, border: `1px solid ${theme.colors.border}`,
    });
    doc.body.appendChild(box);
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const edge = 8;
      const gap = 5;
      const below = g.innerHeight - edge - a.bottom - gap;
      const above = a.top - edge - gap;
      const top = placement === "top" ? above >= b.height || above >= below : below < b.height && above > below;
      const x = align === "left" ? a.left : align === "right" ? a.right - b.width : a.left + (a.width - b.width) / 2;
      box.style.left = `${Math.max(edge, Math.min(x, g.innerWidth - edge - b.width))}px`;
      const y = top ? a.top - gap - b.height : a.bottom + gap;
      box.style.top = `${Math.max(edge, Math.min(y, g.innerHeight - edge - b.height))}px`;
      box.style.visibility = a.bottom <= 0 || a.top >= g.innerHeight ? "hidden" : "visible";
    };
    let scrollRaf = 0;
    const schedulePlace = () => {
      if (typeof g.requestAnimationFrame !== "function") {
        place();
        return;
      }
      if (scrollRaf) return;
      scrollRaf = g.requestAnimationFrame(() => {
        scrollRaf = 0;
        place();
      });
    };
    place();
    g.addEventListener("resize", place);
    g.addEventListener("scroll", schedulePlace, { capture: true, passive: true });
    return () => {
      if (scrollRaf && typeof g.cancelAnimationFrame === "function") {
        g.cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      g.removeEventListener("resize", place);
      g.removeEventListener("scroll", schedulePlace, true);
      box.remove();
    };
  }, [useBodyTooltip, showTip, tooltip, placement, align, theme.colors]);

  const activeHover = hovered && !disabled;
  const activeFocus = focused && !disabled;
  const resolvedIconColor =
    activeHover || activeFocus
      ? (iconColor ?? theme.colors.foreground)
      : (iconColor ?? theme.colors.foregroundMuted);
  const resolvedBg =
    activeHover || activeFocus
      ? theme.colors.surface2
      : (backgroundColor ?? theme.colors.surface1);
  const resolvedBorder = activeFocus
    ? theme.colors.accent
    : activeHover
      ? theme.colors.foregroundMuted
      : (borderColor ?? theme.colors.border);

  return (
    <View ref={anchorRef as never} style={[styles.anchor, showTip && !useBodyTooltip && styles.anchorRaised]}>
      <Pressable
        testID={testID ?? "pw-icon-btn"}
        accessibilityRole="button"
        accessibilityLabel={tooltip}
        aria-expanded={expanded}
        aria-controls={controls}
        disabled={disabled && Platform.OS !== "web"}
        aria-disabled={disabled || undefined}
        onPress={disabled ? undefined : onPress}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={({ pressed }) => [
          styles.button,
          WEB_BUTTON_STYLE,
          disabled && WEB_BUTTON_DISABLED_STYLE,
          {
            width: size,
            height: size,
            backgroundColor: resolvedBg,
            borderColor: resolvedBorder,
            opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
          },
          style,
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={resolvedIconColor} />
        ) : (
          <View
            style={[
              styles.iconSlot,
              WEB_ICON_SLOT_STYLE,
              { width: iconSize, height: iconSize },
            ]}
          >
            <Icon name={icon} size={iconSize} color={resolvedIconColor} />
          </View>
        )}
      </Pressable>

      {showTip && !useBodyTooltip ? (
        <View
          testID="pw-tooltip-box"
          pointerEvents="none"
          style={[
            styles.tooltipBox,
            placement === "top" ? styles.tipTop : styles.tipBottom,
            align === "right"
              ? styles.alignRight
              : align === "left"
                ? styles.alignLeft
                : styles.alignCenter,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text
            style={[styles.tooltipText, { color: theme.colors.foreground }]}
          >
            {tooltip}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: "relative",
  },
  anchorRaised: {
    zIndex: 999,
  },
  button: {
    display: "flex",
    flexDirection: "row",
    padding: 0,
    margin: 0,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  iconSlot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  tooltipBox: {
    position: "absolute",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    zIndex: 1000,
    maxWidth: 220,
  },
  tipBottom: {
    top: "100%",
    marginTop: 5,
  },
  tipTop: {
    bottom: "100%",
    marginBottom: 5,
  },
  alignRight: {
    right: 0,
  },
  alignLeft: {
    left: 0,
  },
  alignCenter: {
    left: 0,
  },
  tooltipText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "500",
  },
});
