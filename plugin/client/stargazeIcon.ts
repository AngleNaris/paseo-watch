import type { PluginSvgIcon } from "@getpaseo/plugin/client";

// Match Moonphase's sidebar frame while keeping the full crest in other surfaces.
export const STARGAZE_SIDEBAR_ICON: PluginSvgIcon = {
  svg: [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">',
    '<rect x="2.25" y="2.25" width="19.5" height="19.5" stroke="currentColor" stroke-width="1.5"/>',
    '<path d="M12 5.25Q13.4 10.6 18.75 12Q13.4 13.4 12 18.75Q10.6 13.4 5.25 12Q10.6 10.6 12 5.25Z" fill="currentColor"/>',
    "</svg>",
  ].join(""),
};

/**
 * Full-bleed sharp arcane-border Observatory Crest ("观星台 · Stargaze") inline SVG icon.
 */
export const STARGAZE_SVG_ICON: PluginSvgIcon = {
  svg: [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">',
    '<path d="M1 1H23V23H1Z" stroke="currentColor" stroke-width="1.1" opacity="0.6"/>',
    '<path d="M1 1L5.2 2.2L3.2 3.2L2.2 5.2ZM23 1L18.8 2.2L20.8 3.2L21.8 5.2ZM23 23L18.8 21.8L20.8 20.8L21.8 18.8ZM1 23L5.2 21.8L3.2 20.8L2.2 18.8Z" fill="currentColor"/>',
    '<path d="M12 1.5V22.5M1.5 12H22.5" stroke="currentColor" stroke-width="0.9" opacity="0.4"/>',
    '<path d="M5.2 5.2H18.8V18.8H5.2Z" stroke="currentColor" stroke-width="1.15" opacity="0.72"/>',
    '<path d="M12 2.6L21.4 12L12 21.4L2.6 12Z" stroke="currentColor" stroke-width="1.4"/>',
    '<path d="M12 6.4L13.3 10.7L17.6 12L13.3 13.3L12 17.6L10.7 13.3L6.4 12L10.7 10.7Z" fill="currentColor"/>',
    "</svg>",
  ].join(""),
};
