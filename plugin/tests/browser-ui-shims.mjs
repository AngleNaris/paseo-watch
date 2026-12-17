export const RN_SHIM = `
  import React from "react";
  export const Platform = { OS: "web" };
  export const Linking = { openURL: async () => {} };
  export const Alert = { alert() {} };
  export const StyleSheet = { create: (x) => x, hairlineWidth: 1 };
  function flatten(s) {
    return Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean).map(flatten)) : (s || {});
  }
  function nativeStyle(raw) {
    const s = { borderWidth: 0, ...flatten(raw) };
    if (typeof s.lineHeight === "number") s.lineHeight += "px";
    for (const [k, sides] of Object.entries({
      paddingHorizontal: ["paddingLeft", "paddingRight"],
      paddingVertical: ["paddingTop", "paddingBottom"],
      marginHorizontal: ["marginLeft", "marginRight"],
      marginVertical: ["marginTop", "marginBottom"],
    })) {
      if (s[k] !== undefined) {
        for (const side of sides) s[side] = s[k];
        delete s[k];
      }
    }
    if (Object.keys(s).some((k) => /^border.*Width$/.test(k) && s[k] > 0)) s.borderStyle = "solid";
    return s;
  }
  function makeNode(tag) {
    return React.forwardRef(function Node(
      {
        children, style, testID, accessibilityLabel, accessibilityRole,
        accessibilityLiveRegion, onPress, onHoverIn, onHoverOut, onChangeText,
        onFocus, onBlur, numberOfLines, textAlignVertical, placeholderTextColor,
        pointerEvents, contentContainerStyle, resizeMode, editable, multiline, ...props
      },
      ref,
    ) {
      if (testID) window.__harness?.onViewRender?.(testID);
      const extra = {};
      if (tag === "button") extra.type = "button";
      if (onPress) extra.onClick = onPress;
      if (onHoverIn) extra.onMouseEnter = onHoverIn;
      if (onHoverOut) extra.onMouseLeave = onHoverOut;
      if (onFocus) extra.onFocus = onFocus;
      if (onBlur) extra.onBlur = onBlur;
      if (onChangeText) extra.onChange = (e) => onChangeText(e.target.value);
      if (editable === false) extra.disabled = true;
      const safeProps = {};
      for (const [k, v] of Object.entries(props)) {
        // Mirror real react-native-web: strip arbitrary data-* attributes on RN primitives
        // (real RNW only maps testID -> data-testid, aria-*, role, and standard DOM props).
        if (k.startsWith("data-")) continue;
        safeProps[k] = v;
      }
      return React.createElement(
        tag,
        {
          ...safeProps,
          ...extra,
          ref,
          "data-testid": testID,
          "aria-label": accessibilityLabel,
          "aria-live": accessibilityLiveRegion,
          role: accessibilityRole ?? props.role,
          style: {
            ...(tag === "div" ? { display: "flex", flexDirection: "column", minWidth: 0 } : {}),
            ...(tag === "button" ? { display: "flex", flexDirection: "column", backgroundColor: "transparent", color: "inherit", font: "inherit", textAlign: "left", padding: 0, margin: 0, cursor: "pointer" } : {}),
            ...(numberOfLines === 1 ? { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } : {}),
            ...(numberOfLines && numberOfLines > 1 ? { display: "-webkit-box", WebkitLineClamp: numberOfLines, WebkitBoxOrient: "vertical", overflow: "hidden" } : {}),
            ...(pointerEvents ? { pointerEvents } : {}),
            ...nativeStyle(typeof style === "function" ? style({ pressed: false }) : style),
          },
        },
        children,
      );
    });
  }
  export const View = makeNode("div");
  export const Text = makeNode("span");
  export const Pressable = makeNode("button");
  export const ScrollView = makeNode("div");
  export const Image = makeNode("img");
  const SingleTextInput = makeNode("input");
  const MultiTextInput = makeNode("textarea");
  export const TextInput = React.forwardRef((props, ref) =>
    props.multiline
      ? React.createElement(MultiTextInput, { ...props, ref })
      : React.createElement(SingleTextInput, { type: "text", ...props, ref }),
  );
  export const Modal = () => null;
  export const ActivityIndicator = ({ color }) => React.createElement("span", { role: "progressbar", "data-pw-spinner": "1", style: { display: "inline-block", width: 12, height: 12, border: "2px solid " + (color || "currentColor"), borderTopColor: "transparent", borderRadius: "50%" } });
`;

export const PASEO_SHIM = `
  import React from "react";
  const ICONS = {
    Paperclip: '<path d="M21 11.5 12 20.5a6 6 0 0 1-8.5-8.5l9.5-9.5a4 4 0 0 1 5.7 5.7L9.2 17.7a2 2 0 0 1-2.8-2.8l8.7-8.7"/>',
    MoreHorizontal: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    Trash2: '<path d="M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/>',
    Pencil: '<path d="m15 5 4 4M4 20l1-5L16 4l4 4L9 19z"/>',
    Bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
    SlidersHorizontal: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
    Settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    CheckCheck: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
    RefreshCw: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    ChevronDown: '<path d="m6 9 6 6 6-6"/>',
    ChevronUp: '<path d="m18 15-6-6-6 6"/>',
    Inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    Bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
    Check: '<path d="M20 6 9 17l-5-5"/>',
    X: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    Folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    Quote: '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
    CornerUpLeft: '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
    CornerDownLeft: '<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>',
    Send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
    Shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    HelpCircle: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    AlertCircle: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    CheckCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
    ExternalLink: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    Server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/>',
    Copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    ArrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    AlertTriangle: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    Image: '<rect x="3" y="3" width="18" height="18" rx="0"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    Film: '<rect x="2" y="2" width="20" height="20" rx="0"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/>',
    Volume2: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
    FileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
    Maximize2: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
    Download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    RotateCcw: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    Bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
    Plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  };
  export const Icon = ({ name, color, size = 14 }) =>
    React.createElement("svg", {
      width: size, height: size, viewBox: "0 0 24 24", fill: "none",
      stroke: color || "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round",
      "data-icon": name,
      "aria-hidden": true, style: { display: "block", flexShrink: 0, pointerEvents: "none" },
      dangerouslySetInnerHTML: { __html: ICONS[name] || '<circle cx="12" cy="12" r="8"/>' },
    });
  export const Markdown = ({ children }) => {
    const text = typeof children === "string" ? children : String(children ?? "");
    const parts = [];
    let last = 0;
    for (const m of text.matchAll(/\\[([^\\]\\r\\n]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g)) {
      if (m.index > last) parts.push(text.slice(last, m.index));
      parts.push(React.createElement("a", { key: m.index, href: m[2], target: "_blank", rel: "noopener noreferrer" }, m[1]));
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return React.createElement("div", { style: { fontSize: 13, lineHeight: "20px", whiteSpace: "pre-wrap" } }, parts.length ? parts : children);
  };
  export const Loading = () => React.createElement("span", { "data-testid": "paseo-loading" }, "加载中…");
  export const Modal = Object.assign(() => null, { Content: () => null });
  export const SettingsCard = ({ children, testID }) => React.createElement("div", {
    "data-testid": testID,
    "data-paseo-settings-card": "1",
    style: { display: "flex", flexDirection: "column", backgroundColor: "var(--pw-ui-surface)", border: "1px solid var(--pw-ui-border)", minWidth: 0, width: "100%" },
  }, children);
  export const SettingsSelect = p => React.createElement("div", {
    "data-testid": p.testID,
    "data-paseo-settings-row": "1",
    style: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 12px", minHeight: 44, minWidth: 0 },
  },
    React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: 3, flex: 1, minWidth: 0 } },
      React.createElement("span", { style: { fontSize: 13, fontWeight: 500, color: "var(--pw-ui-fg)", lineHeight: "18px" } }, p.label),
      p.hint && React.createElement("small", { style: { fontSize: 11.5, color: "var(--pw-ui-muted)", lineHeight: "16px" } }, p.hint),
    ),
    React.createElement("select", {
      "aria-label": p.label, value: p.value, disabled: p.disabled,
      style: {
        minWidth: 136, maxWidth: "56%", height: 32, padding: "0 8px",
        backgroundColor: "var(--pw-ui-surface0)", color: "var(--pw-ui-fg)",
        border: "1px solid var(--pw-ui-border)", borderRadius: 0, fontSize: 12.5,
      },
      onChange: e => p.onValueChange(e.target.value),
    }, p.options.map(x => React.createElement("option", { key: x.value, value: x.value }, x.label))),
  );
  export const ScrollView = React.forwardRef(({ children, style, contentContainerStyle, ...rest }, ref) =>
    React.createElement("div", { ...rest, ref, style: { display: "flex", flexDirection: "column", overflowY: "auto", flex: 1, minHeight: 0, ...style, ...contentContainerStyle } }, children));
  export const copyText = async () => {};
  export const useToast = () => ({ show(m) { window.__harness?.toasts.push(m); }, error(m) { window.__harness?.toasts.push("ERR:" + m); } });
  export const useRpc = (contract) => (input) => window.__harness.invokeRpc(contract.name, input);
  export const useSubscription = (_contract, _input, onEvent) => { window.__harness.streamCb = onEvent; return { status: "live" }; };
  export const useComposer = () => {
    if (window.__mountedComposer) return window.__mountedComposer;
    throw new Error("no composer context");
  };
  const EMPTY_COMPOSERS = [];
  export const useComposers = (selector) => {
    if (selector && "agentId" in selector && window.__composersByAgent?.[selector.agentId]) {
      return window.__composersByAgent[selector.agentId];
    }
    return EMPTY_COMPOSERS;
  };
  export const defineRpc = (x) => x;
  export const defineSettings = (x) => x;
  export const defineSubscription = (x) => x;
  export const PluginAttachmentSearchPayloadSchema = {};
`;
