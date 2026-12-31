/**
 * The icons of `ui/components/Icons.tsx` as SVG text, because a mod cannot load React or image files.
 * Only the desktop app draws them. Elsewhere `kit.ts` draws the glyph that stands beside each one.
 */
import type { StandardStatus } from '../../../core/server/task-status';
import type { TaskStatus, AgentBrand } from '../../../ui/types';

export interface Icon {
  glyph: string;
  source: string;
}

// An SVG is drawn as a picture and cannot follow the theme, so these read on light and dark alike.
const GREY = '#8b8f9a';
const FAINT = '#8b8f9a55';
// Brand marks are `fill="currentColor"` in the assets, so they take INK instead of GREY: the official
// logos are solid shapes, and the paler grey made Factory and Pi look washed out beside the other icons.
// The marks carry a class so a <style> in each brand SVG can switch them on dark pages; where the media
// query does not run, INK still reads on both themes.
const INK = '#565c68';
const INK_DARK = '#b9bdc6';
const BRAND_STYLE = `<style>.wm{fill:${INK}}@media (prefers-color-scheme:dark){.wm{fill:${INK_DARK}}}</style>`;
const BLUE = '#4f73e8';
const GREEN = '#26a55c';
const YELLOW = '#e0a92e';
const RED = '#e5484d';
const PURPLE = '#8f6df0';

const svg = (box: number, body: string, size = 14) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${box} ${box}" fill="none">${body}</svg>`;

const line = (body: string, color = GREY) =>
  svg(16, `<g stroke="${color}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${body}</g>`);

const icon = (glyph: string, source: string): Icon => ({ glyph, source });

const PR = '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6a2 2 0 0 0-2-2H8"/>';
const PR_MERGED = '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="11.5" r="1.5"/><path d="M4.5 5v6M6 3.5h2.5a3 3 0 0 1 3 3V10"/>';

export const ICONS = {
  logo: icon('⛓', svg(24, `<g stroke="${GREY}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="4.5" r="2.3"/><path d="M6.4 5.8c2.5.9 4.4 2.5 5.6 5M12 10.8v6.6M12 10.8h6.4M12 14.1h6.4M12 17.4h6.4"/><circle cx="19.5" cy="10.8" r="1.7"/><circle cx="19.5" cy="14.1" r="1.7"/><circle cx="19.5" cy="17.4" r="1.7"/></g>`, 16)),
  tasks: icon('', line('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3"/>')),
  agents: icon('', line('<rect x="3" y="4.5" width="10" height="8" rx="2.2"/><path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6 10.5h4"/>')),
  inbox: icon('', line('<path d="M2.5 9l1.8-5.5h7.4L13.5 9v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9z"/><path d="M2.5 9h3l1 1.8h3L10.5 9h3"/>')),
  prs: icon('', line(PR)),
  files: icon('', line('<path d="M9.5 2H4.5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2z"/><path d="M9.5 2v3.5H13"/>')),
  settings: icon('', line('<circle cx="8" cy="8" r="2.2"/><path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1"/>')),
  refresh: icon('↻', line('<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 3.2v2.4h-2.4"/>')),
  copy: icon('⧉', line('<rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M10.5 3.3A1.3 1.3 0 0 0 9.2 2.5H4.3a1.8 1.8 0 0 0-1.8 1.8v4.9c0 .6.3 1 .8 1.3"/>')),
  left: icon('‹', line('<path d="M9.5 4.5L6 8l3.5 3.5"/>')),
  filter: icon('≡', line('<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>')),
  plus: icon('+', line('<path d="M8 3v10M3 8h10"/>')),
  tick: icon('✓', line('<path d="M3.8 8.4l2.8 2.8 5.6-6"/>')),
  close: icon('×', line('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>')),
  more: icon('⋯', svg(16, [3.6, 8, 12.4].map((x) => `<circle cx="${x}" cy="8" r="1.15" fill="${GREY}"/>`).join(''))),
  clock: icon('', svg(16, `<g stroke="${GREY}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6"/><path d="M8 4.6V8l2.4 1.6"/></g>`, 11)),
  smallDown: icon('', svg(12, `<path d="M3 4.5l3 3 3-3" stroke="${GREY}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`, 9)),
  down: icon('▾', line('<path d="M4.5 6.5L8 10l3.5-3.5"/>')),
  up: icon('▴', line('<path d="M4.5 9.5L8 6l3.5 3.5"/>')),
  right: icon('▸', line('<path d="M6.5 4.5L10 8l-3.5 3.5"/>')),
  prOpen: icon('⇄', line(PR, GREEN)),
  prClosed: icon('⇄', line(PR, RED)),
  prMerged: icon('⇄', line(PR_MERGED, PURPLE)),
  issue: icon('◎', svg(16, `<path fill="${GREY}" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>`)),
  user: icon('●', line('<circle cx="8" cy="5.2" r="2.6"/><path d="M3.4 13.6c.7-2.6 2.5-3.9 4.6-3.9s3.9 1.3 4.6 3.9"/>')),
} as const;

const ring = (color: string, more = '') => svg(14, `<circle cx="7" cy="7" r="5.5" stroke="${color}" stroke-width="1.45"${more}/>`);
const inRing = (color: string, body: string) => svg(14, `<circle cx="7" cy="7" r="5.5" stroke="${color}" stroke-width="1.45"/>${body}`);
const onDisc = (color: string, path: string) =>
  svg(14, `<circle cx="7" cy="7" r="6" fill="${color}"/><path d="${path}" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`);

const STATUS_SVG: Record<StandardStatus, string> = {
  backlog: ring(GREY, ' stroke-dasharray="1.4 2.056"'),
  todo: ring(GREY),
  in_progress: inRing(YELLOW, `<path d="M7 3.8A3.2 3.2 0 0 1 7 10.2V3.8Z" fill="${YELLOW}"/>`),
  in_review: inRing(GREEN, `<path d="M7 3.8A3.2 3.2 0 1 1 3.8 7H7V3.8Z" fill="${GREEN}"/>`),
  staging: inRing(GREEN, `<path d="M4 7l2 2 4-4" stroke="${GREEN}" stroke-width="1.4" stroke-linejoin="round"/>`),
  done: onDisc(BLUE, 'M4.35 7.25L6.1 9L9.7 5.2'),
  canceled: onDisc(GREY, 'M4.85 4.85L9.15 9.15M9.15 4.85L4.85 9.15'),
};
const WAITING_SVG = inRing(YELLOW, `<circle cx="7" cy="7" r="2.4" fill="${YELLOW}"/>`);
const CUSTOM_SVG = svg(14, `<path d="M7 1.5 12.5 7 7 12.5 1.5 7Z" stroke="${GREY}" stroke-width="1.4" stroke-linejoin="round"/>`);

export const statusSvg = (status: TaskStatus, waiting: boolean): string =>
  waiting ? WAITING_SVG : (STATUS_SVG[status as StandardStatus] ?? CUSTOM_SVG);

const bars = (on: number) =>
  svg(14, [[1.5, 7.6, 4.2], [5.75, 5, 6.8], [10, 2.4, 9.4]].map(([x, y, h], i) =>
    `<rect x="${x}" y="${y}" width="2.3" height="${h}" rx=".65" fill="${i < on ? GREY : FAINT}"/>`).join(''), 13);

const dot = (color: string) => svg(6, `<circle cx="3" cy="3" r="3" fill="${color}"/>`, 6);

const DOT_COLORS = { pending: GREY, running: BLUE, waiting: YELLOW, failed: RED } as const;
export type Dot = keyof typeof DOT_COLORS;

/** The worker states that ask for a look. The others show the logo alone. */
export const DOT_SVG: Record<Dot, string> = {
  pending: dot(DOT_COLORS.pending), running: dot(DOT_COLORS.running), waiting: dot(DOT_COLORS.waiting), failed: dot(DOT_COLORS.failed),
};

const TICK = 'M4.35 7.25L6.1 9L9.7 5.2';
export const CHECK_SVG = {
  round: { on: onDisc(BLUE, TICK), off: ring(GREY) },
  square: {
    on: svg(14, `<rect x="1" y="1" width="12" height="12" rx="3" fill="${BLUE}"/><path d="${TICK}" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`),
    off: svg(14, `<rect x="1.7" y="1.7" width="10.6" height="10.6" rx="2.6" stroke="${GREY}" stroke-width="1.3"/>`),
  },
} as const;

export const CI_SVG = {
  pass: line('<path d="M3.8 8.4l2.8 2.8 5.6-6"/>', GREEN),
  fail: line('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>', RED),
  pending: svg(14, `<circle cx="7" cy="7" r="3" fill="${YELLOW}"/>`),
} as const;

export const PRIORITY_SVG = {
  Urgent: svg(14, `<rect x="1" y="1" width="12" height="12" rx="3" fill="${GREY}"/><rect x="6.35" y="3.5" width="1.3" height="4.4" rx=".65" fill="#fff"/><circle cx="7" cy="9.8" r=".8" fill="#fff"/>`, 13),
  High: bars(3),
  Medium: bars(2),
  Low: bars(1),
  none: svg(14, [1.3, 5.8, 10.3].map((x) => `<rect x="${x}" y="6.3" width="2.4" height="1.4" rx=".5" fill="${FAINT}"/>`).join(''), 13),
} as const;

// `ui/assets/agent-icons/` as inline SVG. Factory and Pi take INK (their marks are `currentColor`
// in the assets); Antigravity keeps the official blurred palette as clipped radial washes.
const BRANDS: Record<AgentBrand, string> = {
  claude: svg(24, '<path fill="#D97757" fill-rule="evenodd" clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"/>', 16),
  codex: svg(24, '<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#B1A7FF"/><stop offset=".5" stop-color="#7A9DFF"/><stop offset="1" stop-color="#3941FF"/></linearGradient></defs><path fill="url(#g)" d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"/>', 16),
  droid: svg(24, `${BRAND_STYLE}<g transform="translate(12 12) scale(0.064897) translate(-252.5 -252)">
    <path class="wm" fill="currentColor" fill-rule="evenodd" d="M321.997 150.712C321.401 150.568 320.844 150.299 320.363 149.925C319.883 149.551 319.491 149.08 319.215 148.544C318.938 148.008 318.783 147.42 318.76 146.821C318.738 146.22 318.848 145.624 319.084 145.07C327.226 125.716 330.819 110.23 325.021 103.747C309.666 86.5471 248.085 120.749 228.451 132.333C227.925 132.642 227.337 132.837 226.728 132.903C226.118 132.969 225.501 132.906 224.918 132.719C224.336 132.531 223.801 132.223 223.351 131.815C222.902 131.407 222.548 130.909 222.313 130.356C214.06 111.043 205.384 97.6094 196.589 97.0268C173.279 95.4688 154.491 162.187 148.991 183.932C148.844 184.515 148.57 185.06 148.188 185.528C147.805 185.998 147.323 186.381 146.775 186.651C146.227 186.921 145.626 187.072 145.012 187.094C144.399 187.116 143.788 187.009 143.221 186.778C123.406 178.825 107.545 175.316 100.914 180.98C83.305 195.978 118.315 256.126 130.175 275.304C130.492 275.816 130.692 276.391 130.76 276.987C130.829 277.582 130.765 278.186 130.573 278.755C130.381 279.325 130.065 279.847 129.647 280.286C129.228 280.725 128.718 281.07 128.15 281.298C108.384 289.359 94.6306 297.834 94.0272 306.424C92.439 329.192 160.74 347.544 183.01 352.916C183.605 353.061 184.16 353.33 184.64 353.704C185.118 354.077 185.509 354.548 185.785 355.083C186.061 355.618 186.215 356.205 186.237 356.803C186.26 357.402 186.151 357.998 185.916 358.551C177.773 377.905 174.181 393.398 179.979 399.874C195.334 417.074 256.921 382.877 276.556 371.293C277.081 370.984 277.67 370.789 278.28 370.722C278.889 370.655 279.507 370.717 280.09 370.905C280.673 371.093 281.207 371.402 281.657 371.81C282.106 372.219 282.46 372.717 282.694 373.271C290.947 392.578 299.616 406.012 308.417 406.601C331.728 408.153 350.516 341.44 356.009 319.688C356.157 319.106 356.432 318.562 356.816 318.094C357.2 317.625 357.682 317.243 358.231 316.974C358.779 316.705 359.381 316.554 359.995 316.533C360.608 316.511 361.219 316.619 361.786 316.85C381.601 324.803 397.455 328.304 404.093 322.648C421.702 307.65 386.684 247.495 374.825 228.317C374.51 227.804 374.312 227.229 374.245 226.634C374.177 226.039 374.242 225.436 374.434 224.868C374.626 224.299 374.941 223.777 375.358 223.338C375.775 222.899 376.284 222.552 376.85 222.323C396.623 214.261 410.376 205.786 410.973 197.196C412.568 174.428 344.26 156.078 321.997 150.712ZM295.254 128.885C299.734 136.73 276.646 189 259.474 225.561C259.186 226.172 258.715 226.682 258.121 227.024C257.528 227.365 256.842 227.521 256.155 227.47C255.468 227.419 254.814 227.164 254.28 226.739C253.746 226.314 253.358 225.739 253.169 225.093C246.234 201.322 238.306 173.392 229.824 149.683C229.491 148.752 229.508 147.736 229.871 146.817C230.235 145.897 230.921 145.133 231.808 144.662C252.989 133.363 289.234 118.358 295.254 128.885ZM193.746 135.355C202.589 137.807 224.103 190.714 238.424 228.426C238.664 229.056 238.699 229.742 238.527 230.393C238.354 231.044 237.983 231.627 237.461 232.065C236.939 232.503 236.292 232.775 235.608 232.844C234.923 232.913 234.234 232.775 233.632 232.45C211.501 220.453 185.694 206.159 162.529 195.253C161.622 194.823 160.901 194.093 160.493 193.192C160.085 192.292 160.018 191.279 160.303 190.335C167.12 167.736 181.865 132.069 193.746 135.355ZM126.652 210.04C134.676 205.664 188.197 228.216 225.621 244.989C226.248 245.269 226.771 245.73 227.12 246.31C227.47 246.889 227.629 247.56 227.577 248.23C227.524 248.901 227.264 249.54 226.828 250.062C226.393 250.582 225.805 250.962 225.143 251.147C200.813 257.921 172.211 265.664 147.937 273.949C146.985 274.272 145.946 274.255 145.007 273.9C144.067 273.545 143.286 272.876 142.805 272.011C131.257 251.322 115.867 215.92 126.652 210.04ZM133.275 309.188C135.779 300.551 189.952 279.537 228.562 265.548C229.207 265.315 229.91 265.28 230.576 265.448C231.243 265.617 231.84 265.98 232.288 266.49C232.736 266.999 233.015 267.631 233.085 268.299C233.155 268.968 233.015 269.641 232.682 270.23C220.392 291.846 205.758 317.053 194.592 339.672C194.156 340.561 193.409 341.269 192.486 341.668C191.563 342.068 190.525 342.134 189.557 341.853C166.42 335.235 129.905 320.792 133.275 309.188ZM209.739 374.722C205.252 366.884 228.347 314.608 245.519 278.054C245.806 277.442 246.279 276.931 246.872 276.59C247.465 276.249 248.151 276.093 248.838 276.144C249.525 276.194 250.179 276.45 250.713 276.875C251.247 277.3 251.634 277.874 251.824 278.521C258.759 302.285 266.686 330.222 275.169 353.932C275.499 354.862 275.481 355.877 275.117 356.795C274.752 357.713 274.064 358.475 273.178 358.945C252.004 370.223 215.752 385.256 209.76 374.722H209.739ZM311.247 368.252C302.397 365.807 280.883 312.894 266.562 275.182C266.322 274.55 266.285 273.862 266.458 273.21C266.63 272.559 267.003 271.974 267.526 271.536C268.049 271.097 268.697 270.826 269.382 270.758C270.068 270.69 270.759 270.83 271.361 271.157C293.485 283.154 319.299 297.455 342.457 308.362C343.366 308.789 344.089 309.519 344.497 310.42C344.905 311.321 344.971 312.335 344.683 313.28C337.872 335.912 323.128 371.544 311.247 368.252ZM378.341 293.566C370.31 297.949 316.795 275.391 279.365 258.618C278.738 258.338 278.215 257.877 277.866 257.297C277.516 256.718 277.357 256.047 277.409 255.377C277.461 254.706 277.722 254.067 278.158 253.546C278.593 253.025 279.181 252.646 279.843 252.461C304.18 245.687 332.775 237.943 357.049 229.658C358.003 229.335 359.043 229.353 359.984 229.709C360.925 230.065 361.706 230.737 362.188 231.603C373.729 252.285 389.119 287.693 378.341 293.566ZM371.718 194.419C369.207 203.063 315.041 224.077 276.431 238.066C275.784 238.3 275.08 238.335 274.413 238.167C273.746 237.999 273.148 237.635 272.698 237.124C272.249 236.613 271.972 235.98 271.903 235.31C271.833 234.641 271.975 233.966 272.311 233.377C284.594 211.768 299.228 186.554 310.394 163.935C310.833 163.048 311.58 162.343 312.502 161.945C313.425 161.546 314.462 161.481 315.429 161.76C338.566 168.413 375.081 182.815 371.718 194.419Z"/>
  </g>`, 16),
  grok: svg(24, `${BRAND_STYLE}<path class="wm" fill="currentColor" d="M20.6 8.1A9.5 9.5 0 1 1 15.9 3.4L13.6 5.7A6.5 6.5 0 1 0 18.5 12H14L11 15H7L21 1H24L16 9H21Z"/>`, 16),
  pi: svg(24, `${BRAND_STYLE}<g transform="translate(12 12) scale(0.0339227) translate(-280 -280)">
    <path class="wm" fill="currentColor" d="M420 280H280V140H0V0H420V280Z"/>
    <path class="wm" fill="currentColor" d="M560 560H420V280H560V560Z"/>
    <path class="wm" fill="currentColor" d="M140 560H0V140H140V280H280V420H140V560Z"/>
  </g>`, 16),
  antigravity: svg(24, `<defs>
    <clipPath id="w-agmark"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"/></clipPath>
    <radialGradient id="w-agc-blue" gradientUnits="userSpaceOnUse" cx="11.3" cy="19" r="10"><stop offset="0%" stop-color="#5B9DFF"/><stop offset="100%" stop-color="#3186FF" stop-opacity="0"/></radialGradient>
    <radialGradient id="w-agc-green" gradientUnits="userSpaceOnUse" cx="3.5" cy="12" r="9"><stop offset="0%" stop-color="#3ED685"/><stop offset="100%" stop-color="#00B95C" stop-opacity="0"/></radialGradient>
    <radialGradient id="w-agc-yellow" gradientUnits="userSpaceOnUse" cx="10" cy="3" r="8"><stop offset="0%" stop-color="#FFDF6E"/><stop offset="100%" stop-color="#FFC020" stop-opacity="0"/></radialGradient>
    <radialGradient id="w-agc-red" gradientUnits="userSpaceOnUse" cx="22" cy="1" r="14"><stop offset="44%" stop-color="#FC5135"/><stop offset="100%" stop-color="#FC5243" stop-opacity="0"/></radialGradient>
  </defs>
  <g clip-path="url(#w-agmark)">
    <rect x="-2" y="-2" width="28" height="28" fill="#3186FF"/>
    <rect x="-2" y="-2" width="28" height="28" fill="url(#w-agc-blue)"/>
    <rect x="-2" y="-2" width="28" height="28" fill="url(#w-agc-green)"/>
    <rect x="-2" y="-2" width="28" height="28" fill="url(#w-agc-yellow)"/>
    <rect x="-2" y="-2" width="28" height="28" fill="url(#w-agc-red)"/>
  </g>`, 16),
};

// Mask the moving band to the stationary logo. The final two keyframes hold it offscreen.
const SHEEN = `<defs>
    <linearGradient id="ws-sh-grad" gradientUnits="objectBoundingBox" x1="0.047" y1="0.289" x2="0.953" y2="0.711">
      <stop offset="0.3" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0.95"/>
      <stop offset="0.7" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <mask id="ws-sh-sheen" style="mask-type:alpha"><use href="#logo"/></mask>
  </defs>
  <g id="highlight" mask="url(#ws-sh-sheen)">
    <rect x="-10" y="-10" width="44" height="44" fill="url(#ws-sh-grad)">
      <animateTransform attributeName="transform" type="translate" values="-30 0;30 0;30 0" keyTimes="0;0.65;1" dur="1.65s" repeatCount="indefinite" calcMode="spline" keySplines="0.42 0 0.58 1;0.42 0 0.58 1"/>
    </rect>
  </g>
  <style>@media (prefers-reduced-motion:reduce){#highlight{display:none}}</style>`;

/** The logo of a CLI, with a dot on its upper right corner if there is one to show. */
export function brandSvg(provider: AgentBrand, mark?: Dot, size = 16, sheen = false): string {
  let logo = (BRANDS[provider] ?? BRANDS.antigravity).replace('width="16" height="16"', `width="${size}" height="${size}"`);
  if (sheen) logo = logo.replace('>', '><g id="logo">').replace('</svg>', `</g>${SHEEN}</svg>`);
  return mark ? logo.replace('</svg>', `<circle cx="19.8" cy="4.2" r="4.2" fill="${DOT_COLORS[mark]}"/></svg>`) : logo;
}
