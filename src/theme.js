// ── What the app looks like: sizes and colours, in one place ─────────────────
// Every font size and every named colour in the app comes from here
// (server/test/theme-tokens.test.js refuses a loose one). See-through layers (rgba)
// are written where they are used. The crash page in main.jsx has its own values: it
// has to work when nothing else loaded.

// Six sizes. The smallest text is 12 px: it was 8 to 11.5 in some three hundred places.
export const FONT = { xs: 12, sm: 14, md: 16, lg: 20, xl: 28, xxl: 40 };

export const LIGHT = {
  bg:"#ede9e2", bgAlt:"#e4e0d8", white:"#f5f2ec",
  green1:"#1a3326", green2:"#264d3a", green3:"#3f6a52", green4:"#90b8a2", green5:"#dce8e1",
  text:"#0d1812", textMid:"#334a3e", textSoft:"#54685e",
  border:"#cbc6bc", shadow:"rgba(13,24,18,0.05)", shadowMd:"rgba(13,24,18,0.10)",
  electric:"#8a4200", electricBg:"#f0e8de", electricBorder:"#b89070",
  gas:"#7a1c1c",      gasBg:"#ede0e0",    gasBorder:"#b88a8a",
  water:"#10386a",    waterBg:"#dde8f4",  waterBorder:"#80a8cc",
  solar:"#264d3a",    solarBg:"#dce8e1",  solarBorder:"#90b8a2",
  eco:"#264d3a",      ecoBg:"#dce8e1",    ecoBorder:"#90b8a2",
  card:"#f5f2ec", navBg:"rgba(237,233,226,0.97)",
  heroFrom:"#1a3326", heroTo:"#264d3a",
};
export const DARK = {
  // bgAlt is a step lighter than card: empty calendar cells, chips and inputs on
  // a card used to be the card's own colour and disappeared.
  bg:"#0e1714", bgAlt:"#22332b", white:"#1b2a23",
  green1:"#83cb9f", green2:"#69af86", green3:"#97dcad", green4:"#2c463a", green5:"#16241c",
  text:"#e9e6df", textMid:"#a8c4b4", textSoft:"#7e988a",
  border:"#2a4034", shadow:"rgba(0,0,0,0.38)", shadowMd:"rgba(0,0,0,0.52)",
  electric:"#dc8f50", electricBg:"#201408", electricBorder:"#4a2e0c",
  gas:"#db6060",      gasBg:"#200e0e",    gasBorder:"#4a1818",
  water:"#549bdf",    waterBg:"#0c1622",  waterBorder:"#173a64",
  solar:"#69af86",    solarBg:"#0e1c14",  solarBorder:"#1f3e2d",
  eco:"#69af86",      ecoBg:"#0e1c14",    ecoBorder:"#1f3e2d",
  card:"#17241e", navBg:"rgba(14,23,20,0.97)",
  heroFrom:"#102218", heroTo:"#1f3d2d",
};

// Soft colour per subject: [stroke, light background]; dark mode tints the stroke.
export const TINTS = {
  green: ["#2f7a52", "#dff0e4"], amber: ["#b7791f", "#f8ecd2"], orange: ["#c2552d", "#f9e2d8"],
  blue: ["#2f6fa8", "#dfeaf7"], purple: ["#6b5bb5", "#ebe6f8"], teal: ["#1f7f86", "#dbeff0"], grey: ["#7d8781", "#ebe7e0"], red: ["#b3352b", "#f8dfdb"],
};
export const TINTS_DARK = {
  green: ["#7fd1a2"], amber: ["#e8b85c"], orange: ["#ee9572"], blue: ["#86b6e6"], purple: ["#b2a5ee"], teal: ["#6cc6cc"], grey: ["#9aa39e"], red: ["#f0897e"],
};

// The first three places on the leaderboard: [number, disc], in light and dark.
export const MEDALS = [["#5c4300", "#f2cd63"], ["#3c4347", "#cfd6da"], ["#5a2f10", "#e0aa7c"]];

// The same in light and dark: on the dark green screens, on photos, and signals.
export const COLOR = {
  white: "#fff",
  mint: "#a8e0bd",
  ink: "#14301f",
  mintPale: "#e6f2ea",
  leaf: "#4caf50",
  leafDeep: "#2e7d32",
  ok: "#2e7d5b",
  danger: "#c0392b",
  error: "#b00020",
  warn: "#a04000",
  gold: "#e0a800",
  cameraBg: "#0a120e",
  introFrom: "#13281d",
  introTo: "#1d3a2b",
  forest: "#1a3326",
  forestLight: "#264d3a",
  logoFrom: "#142c1e",
  logoMid: "#214834",
  logoTo: "#3c6a50",
  wine: "#7a1c1c",
  bannerBg: "#7a4a00",
  pendingText: "#8a5a00",
  pendingTextDark: "#e7b45a",
  fieldBorder: "#8f8a80",
  fieldError: "#b3261e",
  fieldErrorDark: "#f08c78",
  flagRing: "#e0904a",
  flagBorder: "#e0b48a",
  alertBorder: "#e3a3a3",
  alertBg: "#fdecec",
  readerError: "#e74c3c",
};
