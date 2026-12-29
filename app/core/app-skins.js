// The trimmed Ivri look for the full apps Home shows inside itself (setting
// home.bareApps, on by default). Home adds this CSS to the app's page each
// time it loads; with the setting off the apps look as they ship.
//
// Both apps theme themselves with CSS variables, so the colors are the Ivri
// ones from home/index.html poured into those variables, plus Inter (inlined,
// since the apps load from 127.0.0.1 and can't reach Ivri's files). The few
// buttons hidden are ones that lead out of the app or into its own setup.
// Stirling-PDF's own switches (tools turned off, onboarding) are in
// core/servers.js, stirlingLook().
const fs = require("fs");
const path = require("path");

// Ivri Home's colors, light and dark (home/index.html)
const IVRI = {
  light: { bg: "#eef0f8", bg2: "#e6e9f6", card: "#ffffff", ink: "#292b31", muted: "#6b6f84", faint: "#9a9eb2", hairline: "#d6d9e8", accent: "#796cbf", accentSoft: "rgb(121 108 191 / 0.12)", accentInk: "#ffffff" },
  dark: { bg: "#10121c", bg2: "#141726", card: "#1e2132", ink: "#e4e7f5", muted: "#a3a7bd", faint: "#6f7389", hairline: "#2c2f44", accent: "#b5abfc", accentSoft: "rgb(181 171 252 / 0.12)", accentInk: "#10121c" },
};

const FONT_STACK = `"Inter", system-ui, "Segoe UI", sans-serif`;

let fontCss = null;
function interFontFace(appDir) {
  if (fontCss !== null) return fontCss;
  const dir = path.join(appDir, "node_modules", "@fontsource", "inter", "files");
  fontCss = [400, 500].map((w) => {
    try {
      const b64 = fs.readFileSync(path.join(dir, `inter-latin-${w}-normal.woff2`)).toString("base64");
      return `@font-face { font-family: "Inter"; font-style: normal; font-weight: ${w}; font-display: swap; src: url(data:font/woff2;base64,${b64}) format("woff2"); }`;
    } catch { return ""; }
  }).join("\n");
  return fontCss;
}

const both = (fn) => `${fn(IVRI.light)}\n@media (prefers-color-scheme: dark) {\n${fn(IVRI.dark)}\n}`;

// Stirling-PDF 3: Mantine plus its own --c-* tokens on :root
function stirlingCss() {
  const vars = (c) => `:root, :root[data-theme], html[data-app-theme] {
  --c-primary: ${c.accent} !important; --c-primary-hover: ${c.accent} !important; --c-primary-subtle: ${c.accentSoft} !important;
  --c-bg: ${c.bg} !important; --c-surface: ${c.bg2} !important; --c-bg-raised: ${c.card} !important; --c-surface-raised: ${c.card} !important;
  --c-text: ${c.ink} !important; --c-text-muted: ${c.muted} !important; --c-text-subtle: ${c.faint} !important;
  --c-border: ${c.hairline} !important; --c-border-subtle: ${c.hairline} !important;
  --c-brand: ${c.accent} !important; --c-brand-mark: ${c.accent} !important; --c-brand-mark-soft: ${c.accentSoft} !important;
  --c-accent-fg: ${c.accent} !important; --c-accent-solid: ${c.accent} !important; --c-accent-text: ${c.accent} !important;
  --c-text-on-primary: ${c.accentInk} !important;
  --mantine-color-body: ${c.bg} !important; --mantine-color-text: ${c.ink} !important;
  --mantine-primary-color-filled: ${c.accent} !important; --mantine-primary-color-filled-hover: ${c.accent} !important;
}`;
  return `${both(vars)}
:root { --mantine-font-family: ${FONT_STACK} !important; --font-sans: ${FONT_STACK} !important; }
body, button, input, textarea, select { font-family: ${FONT_STACK} !important; }
/* The logos, the docs link, the account menu and Automate */
.quick-nav-brand, .quick-nav-rail-account, svg[aria-label="Stirling"], [data-testid="docs-button"], .quick-nav-rail-item[aria-label="Automate"] { display: none !important; }`;
}

// Actual: every color is a --color-* variable on :root
function actualCss() {
  const vars = (c) => `:root {
  --color-pageBackground: ${c.bg} !important; --color-pageBackgroundTopLeft: ${c.bg} !important; --color-pageBackgroundBottomRight: ${c.bg2} !important;
  --color-pageText: ${c.ink} !important; --color-pageTextSubdued: ${c.muted} !important; --color-pageTextLight: ${c.faint} !important; --color-pageTextLink: ${c.accent} !important;
  --color-sidebarBackground: ${c.bg2} !important; --color-sidebarBorder: ${c.hairline} !important; --color-sidebarBudgetName: ${c.ink} !important;
  --color-sidebarItemText: ${c.ink} !important; --color-sidebarItemTextSelected: ${c.accent} !important; --color-sidebarItemAccentSelected: ${c.accent} !important;
  --color-sidebarItemBackgroundHover: ${c.accentSoft} !important; --color-sidebarTextSubdued: ${c.muted} !important; --color-sidebarTextMuted: ${c.muted} !important;
  --color-sidebarRedesignBackground: ${c.bg2} !important; --color-sidebarRedesignItemText: ${c.ink} !important; --color-sidebarRedesignItemTextSelected: ${c.accent} !important;
  --color-sidebarRedesignItemAccentSelected: ${c.accent} !important; --color-sidebarRedesignItemBackgroundHover: ${c.accentSoft} !important;
  --color-tableBackground: ${c.card} !important; --color-tableHeaderBackground: ${c.card} !important; --color-tableBorder: ${c.hairline} !important;
  --color-tableText: ${c.ink} !important; --color-tableTextSubdued: ${c.muted} !important; --color-tableBorderSelected: ${c.accent} !important;
  --color-tableRowBackgroundHover: ${c.accentSoft} !important;
  --color-cardBackground: ${c.card} !important; --color-cardBorder: ${c.hairline} !important;
  --color-menuBackground: ${c.card} !important; --color-menuItemText: ${c.ink} !important; --color-menuItemBackgroundHover: ${c.accentSoft} !important; --color-menuBorder: ${c.hairline} !important;
  --color-buttonPrimaryBackground: ${c.accent} !important; --color-buttonPrimaryBorder: ${c.accent} !important; --color-buttonPrimaryText: ${c.accentInk} !important;
  --color-buttonPrimaryBackgroundHover: ${c.accent} !important;
  --color-formInputBorderSelected: ${c.accent} !important; --color-formInputShadowSelected: ${c.accentSoft} !important;
}`;
  return `${both(vars)}
body, button, input, textarea, select { font-family: ${FONT_STACK} !important; }
/* Help menu and privacy mode, which the Budget card already covers */
[data-testid="help-menu-button"], button[aria-label="Enable privacy mode"], button[aria-label="Disable privacy mode"] { display: none !important; }`;
}

const SKINS = { "stirling-pdf": stirlingCss, actual: actualCss };

// The CSS for app id, or null when it has none
function skinFor(id, appDir) {
  const make = SKINS[id];
  if (!make) return null;
  return `${interFontFace(appDir)}\n${make()}`;
}

module.exports = { skinFor, SKINS, IVRI };
