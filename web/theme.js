// Per-client branding from web/theme.json. Everything is validated; a bad value is ignored with a reason.

export const DEFAULT_THEME = Object.freeze({
  name: 'Software factory',
  tagline: 'Watch teams of AI agents turn several requests into tested, reviewed, shipped software at the same time—with you in control.',
  logo: 'assets/software-factory-logo.svg',
  colors: Object.freeze({ primary: '#0C62FB', dark: '#002FAF', accent: '#C41E3A' }),
  requests: Object.freeze([]),
});

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const LOGO = /^assets\/[A-Za-z0-9._-]+\.(svg|png|webp|jpg|jpeg)$/;
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// Returns { theme, problems }. `theme` is always safe to apply.
export function validateTheme(input) {
  const problems = [];
  const given = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const theme = { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors }, requests: [...DEFAULT_THEME.requests] };

  for (const [key, max] of [['name', 60], ['tagline', 200]]) {
    if (given[key] === undefined) continue;
    if (isText(given[key], max)) theme[key] = given[key].trim();
    else problems.push(`"${key}" must be text of 1 to ${max} characters.`);
  }
  if (given.logo !== undefined) {
    if (typeof given.logo === 'string' && LOGO.test(given.logo)) theme.logo = given.logo;
    else problems.push('"logo" must be an image file under assets/, for example "assets/logo.svg".');
  }
  if (given.colors !== undefined) {
    const c = given.colors && typeof given.colors === 'object' ? given.colors : {};
    for (const key of ['primary', 'dark', 'accent']) {
      if (c[key] === undefined) continue;
      if (typeof c[key] !== 'string' || !HEX.test(c[key])) problems.push(`Colour "${key}" must be a hex value like #0C62FB.`);
      else if (contrast(c[key], '#ffffff') < 4.5) problems.push(`Colour "${key}" has too little contrast on white (${contrast(c[key], '#ffffff').toFixed(1)}:1, needs 4.5:1).`);
      else theme.colors[key] = c[key];
    }
  }
  if (given.requests !== undefined) {
    if (!Array.isArray(given.requests)) problems.push('"requests" must be a list of text.');
    else {
      const ok = given.requests.filter((r) => isText(r, 300));
      if (ok.length !== given.requests.length) problems.push('Each request must be text of 1 to 300 characters.');
      if (ok.length > 4) problems.push('Only the first four requests are used.');
      theme.requests = ok.slice(0, 4);
    }
  }
  return { theme, problems };
}

// Puts a validated theme on the page.
export function applyTheme(theme, doc = document) {
  const root = doc.documentElement.style;
  root.setProperty('--blue', theme.colors.primary);
  root.setProperty('--dark', theme.colors.dark);
  root.setProperty('--coral-dark', theme.colors.accent);
  doc.querySelector('meta[name=theme-color]')?.setAttribute('content', theme.colors.dark);
  const brand = doc.querySelector('h1 span');
  if (brand) brand.textContent = theme.name;
  const sub = doc.querySelector('.sub');
  if (sub) sub.textContent = theme.tagline;
  const logo = doc.querySelector('h1 img.logo');
  if (logo) logo.setAttribute('src', theme.logo);
  doc.title = `${theme.name} demo`;
}
