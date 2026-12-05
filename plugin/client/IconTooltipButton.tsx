import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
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

const NO_OUTLINE_WEB =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none" } as unknown as ViewStyle)
    : undefined;

export interface IconTooltipButtonProps {
  theme: PluginTheme;
  icon: string;
  tooltip: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  size?: number;
  iconSize?: number;
  iconColor?: string;
  backgroundColor?: string;
  borderColor?: string;
  placement?: "bottom" | "top";
  align?: "right" | "left" | "center";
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
  disabled = false,
  loading = false,
  size = 28,
  iconSize = 14,
  iconColor,
  backgroundColor,
  borderColor,
  placement = "bottom",
  align = "right",
  style,
}: IconTooltipButtonProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  const showTip = hovered || focused;
  const resolvedIconColor = iconColor ?? theme.colors.foregroundMuted;
  const resolvedBg = backgroundColor ?? theme.colors.surface1;
  const resolvedBorder =
    focused || hovered ? theme.colors.foregroundMuted : (borderColor ?? theme.colors.border);

  return (
    <View style={[styles.anchor, showTip && styles.anchorRaised]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tooltip}
        disabled={disabled}
        onPress={onPress}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={({ pressed }) => [
          styles.button,
          NO_OUTLINE_WEB,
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
          <Icon name={icon} size={iconSize} color={resolvedIconColor} />
        )}
      </Pressable>

      {showTip ? (
        <View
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
            numberOfLines={1}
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
    zIndex: 1,
  },
  anchorRaised: {
    zIndex: 999,
  },
  button: {
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  tooltipBox: {
    position: "absolute",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    zIndex: 1000,
    minWidth: 72,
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
    left: -24,
  },
  tooltipText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "500",
  },
});
