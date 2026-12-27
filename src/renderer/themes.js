// Colour themes. Each has a light and a dark palette; the app picks one from the
// Light / Dark / Match Mac setting. Values become CSS variables on <html>.

const base = {
  light: {
    bg: '#ffffff', panel: '#ffffff', raised: '#ffffff', hover: 'rgba(20,22,28,.045)',
    border: '#e6e7ea', 'border-strong': '#d5d7dc', text: '#1b1c1f', muted: '#676c75', faint: '#686e77',
    star: '#b97a08', danger: '#c93a33', ok: '#177a52', 'on-accent': '#ffffff',
    shadow: '0 10px 40px rgba(20,15,10,.16), 0 2px 8px rgba(20,15,10,.06)'
  },
  dark: {
    bg: '#17191e', panel: '#17191e', raised: '#1f2228', hover: 'rgba(255,255,255,.05)',
    border: '#262a31', 'border-strong': '#333842', text: '#eceef1', muted: '#a0a6b0', faint: '#8a919b',
    star: '#f5b83d', danger: '#ef6a62', ok: '#3fbf8a', 'on-accent': '#17191e',
    shadow: '0 16px 50px rgba(0,0,0,.5), 0 2px 10px rgba(0,0,0,.35)'
  }
};

function accent(hex, strongLight, darkHex, strongDark) {
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(',');
  return {
    light: { accent: hex, 'accent-strong': strongLight, 'accent-soft': `rgba(${rgb(hex)},.11)`, selected: `rgba(${rgb(hex)},.10)`, 'selected-border': `rgba(${rgb(hex)},.35)` },
    dark: { accent: darkHex, 'accent-strong': strongDark, 'accent-soft': `rgba(${rgb(darkHex)},.16)`, selected: `rgba(${rgb(darkHex)},.14)`, 'selected-border': `rgba(${rgb(darkHex)},.42)` }
  };
}

// sb-* colour the sidebar; leave them out and the sidebar follows the page
export const THEMES = [
  {
    id: 'outlook', name: 'Outlook', note: 'New Outlook blue, clean and flat',
    ...merge(accent('#0f6cbd', '#0b5aa0', '#479ef5', '#74b5ff'), {
      light: { sidebar: '#f5f5f5', bg: '#ffffff', panel: '#ffffff', raised: '#ffffff', border: '#e0e0e0', 'border-strong': '#c8c8c8', text: '#242424', muted: '#616161', hover: 'rgba(15,108,189,.06)', selected: '#e5f1fb' },
      dark: { sidebar: '#1b1b1b', bg: '#242424', panel: '#242424', raised: '#2d2d2d', border: '#333333', 'border-strong': '#454545', text: '#f3f3f3', muted: '#adadad' }
    })
  },
  {
    id: 'mailbird', name: 'Mailbird', note: 'Deep teal sidebar, bright accents',
    ...merge(accent('#007a99', '#006e8c', '#35c4e8', '#6fd6f2'), {
      light: { sidebar: '#123a4a', 'sb-text': '#e6f4f8', 'sb-muted': '#9fc6d4', 'sb-faint': '#8ab4c4', 'sb-hover': 'rgba(255,255,255,.08)', 'sb-active': 'rgba(0,169,206,.28)', 'sb-active-text': '#ffffff', 'sb-border': '#1d4c60', border: '#e2e8ec', 'border-strong': '#ccd8de' },
      dark: { sidebar: '#0b2733', bg: '#10202a', panel: '#10202a', raised: '#17303d', border: '#1e3a47', 'border-strong': '#2b4c5c' }
    })
  },
  {
    id: 'barid', name: 'Barid', note: 'Warm and calm',
    ...merge(accent('#c7501c', '#a84315', '#f0844f', '#ff9a68'), {
      light: { sidebar: '#f5f3ef', border: '#e8e5df', 'border-strong': '#d9d5cd', selected: '#fbeee6' },
      dark: { sidebar: '#121418' }
    })
  },
  {
    id: 'ocean', name: 'Ocean', note: 'Crisp office blue',
    ...merge(accent('#0f6cbd', '#0b5aa0', '#479ef5', '#74b5ff'), {
      light: { sidebar: '#f3f6fa', bg: '#ffffff', border: '#e3e8ef', 'border-strong': '#d0d8e3' },
      dark: { sidebar: '#11161d', bg: '#151a21', panel: '#151a21', raised: '#1c232c', border: '#222b36', 'border-strong': '#2f3a48' }
    })
  },
  {
    id: 'navy', name: 'Navy', note: 'Bold dark sidebar',
    ...merge(accent('#2f6fed', '#2258c9', '#5b8dff', '#83a9ff'), {
      light: { sidebar: '#16223a', 'sb-text': '#e8edf7', 'sb-muted': '#9aa8c2', 'sb-faint': '#8fa0bd', 'sb-hover': 'rgba(255,255,255,.07)', 'sb-active': 'rgba(91,141,255,.22)', 'sb-active-text': '#ffffff', 'sb-border': '#22304d' },
      dark: { sidebar: '#0d1424', bg: '#121a2b', panel: '#121a2b', raised: '#18223a', border: '#1f2a42', 'border-strong': '#2b3856' }
    })
  },
  {
    id: 'emerald', name: 'Emerald', note: 'Fresh green',
    ...merge(accent('#0b7a55', '#096647', '#2fc48f', '#5ad8a9'), {
      light: { sidebar: '#f1f7f4', border: '#e1ebe6', 'border-strong': '#cddcd4' },
      dark: { sidebar: '#0f1714', bg: '#141c19', panel: '#141c19', raised: '#1a2420', border: '#22302b', 'border-strong': '#2e3f38' }
    })
  },
  {
    id: 'violet', name: 'Violet', note: 'Soft purple',
    ...merge(accent('#7357ff', '#5d42e6', '#9d88ff', '#b8a8ff'), {
      light: { sidebar: '#f5f3fd', border: '#e7e4f5', 'border-strong': '#d6d1ec' },
      dark: { sidebar: '#13111d', bg: '#181624', panel: '#181624', raised: '#201d30', border: '#29253b', 'border-strong': '#373150' }
    })
  },
  {
    id: 'rose', name: 'Rose', note: 'Gentle pink',
    ...merge(accent('#d6336c', '#b8265a', '#f06595', '#ff8db3'), {
      light: { sidebar: '#fbf3f5', border: '#f0e3e7', 'border-strong': '#e3cfd6' },
      dark: { sidebar: '#1a1215', bg: '#1e171a', panel: '#1e171a', raised: '#271e22', border: '#33272c', 'border-strong': '#44343a' }
    })
  },
  {
    id: 'sand', name: 'Sand', note: 'Paper and ink',
    ...merge(accent('#9a6b2f', '#7f5724', '#d6a45f', '#e8bd7f'), {
      light: { bg: '#fbf8f2', panel: '#fbf8f2', raised: '#ffffff', sidebar: '#f1ebdf', border: '#e6decf', 'border-strong': '#d8cdb8', text: '#2a241b', muted: '#675d4e', faint: '#6f6658' },
      dark: { sidebar: '#16130e', bg: '#1b1813', panel: '#1b1813', raised: '#241f18', border: '#2f2920', 'border-strong': '#3e362a' }
    })
  },
  {
    id: 'graphite', name: 'Graphite', note: 'Quiet monochrome',
    ...merge(accent('#3d4450', '#262b33', '#c9ced6', '#e6e9ee'), {
      light: { sidebar: '#f4f4f5', border: '#e4e4e7', 'border-strong': '#d4d4d8' },
      dark: { 'on-accent': '#141416', sidebar: '#0f0f11', bg: '#141416', panel: '#141416', raised: '#1c1c1f', border: '#26262a', 'border-strong': '#34343a' }
    })
  },
  {
    id: 'midnight', name: 'Midnight', note: 'True black at night',
    ...merge(accent('#5e6ad2', '#4a55b8', '#8b93ff', '#a9afff'), {
      light: { sidebar: '#f4f5f8', border: '#e4e6ec', 'border-strong': '#d3d6df' },
      dark: { sidebar: '#000000', bg: '#000000', panel: '#050506', raised: '#111114', border: '#1c1c21', 'border-strong': '#2a2a31', hover: 'rgba(255,255,255,.06)' }
    })
  }
];

function merge(a, b) {
  return { light: { ...a.light, ...b.light }, dark: { ...a.dark, ...b.dark } };
}

export function themeById(id) {
  return THEMES.find(t => t.id === id) || THEMES[0];
}

/** Colours for a theme in light or dark mode, with every variable filled in. */
export function palette(id, dark) {
  const t = themeById(id);
  const p = { ...base[dark ? 'dark' : 'light'], ...t[dark ? 'dark' : 'light'] };
  p['sb-text'] = p['sb-text'] || p.text;
  p['sb-muted'] = p['sb-muted'] || p.muted;
  p['sb-faint'] = p['sb-faint'] || p.faint;
  p['sb-hover'] = p['sb-hover'] || p.hover;
  p['sb-active'] = p['sb-active'] || p['accent-soft'];
  p['sb-active-text'] = p['sb-active-text'] || p['accent-strong'];
  p['sb-border'] = p['sb-border'] || p.border;
  return p;
}

// Backgrounds drawn behind the sidebar. Plain CSS, so nothing to download.
export const BACKDROPS = [
  { id: 'none', name: 'None' },
  { id: 'dunes', name: 'Dunes', css: 'linear-gradient(160deg, rgba(240,160,90,.30), rgba(214,100,60,.10) 45%, transparent 75%), radial-gradient(120% 60% at 0% 100%, rgba(226,140,70,.28), transparent 70%)' },
  { id: 'aurora', name: 'Aurora', css: 'radial-gradient(90% 50% at 10% 0%, rgba(60,200,170,.32), transparent 70%), radial-gradient(80% 50% at 100% 40%, rgba(120,110,255,.26), transparent 70%), radial-gradient(90% 60% at 20% 100%, rgba(80,160,255,.22), transparent 70%)' },
  { id: 'sunset', name: 'Sunset', css: 'linear-gradient(180deg, rgba(255,120,120,.26), rgba(255,170,90,.18) 45%, rgba(150,110,220,.16) 100%)' },
  { id: 'ocean', name: 'Deep sea', css: 'linear-gradient(200deg, rgba(40,130,220,.30), rgba(20,90,170,.16) 50%, rgba(10,40,90,.20) 100%)' },
  { id: 'meadow', name: 'Meadow', css: 'radial-gradient(100% 60% at 0% 0%, rgba(120,200,110,.30), transparent 70%), radial-gradient(100% 70% at 100% 100%, rgba(40,150,120,.24), transparent 70%)' },
  { id: 'dots', name: 'Dots', css: 'radial-gradient(circle at 1px 1px, rgba(127,127,127,.22) 1px, transparent 1.6px) 0 0 / 14px 14px' },
  { id: 'custom', name: 'Your picture' }
];

// Fonts that come with every Mac, plus the system default
export const FONTS = [
  { id: 'system', name: 'San Francisco', css: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Arabic", "Geeza Pro", "Segoe UI", system-ui, sans-serif' },
  { id: 'rounded', name: 'Rounded', css: 'ui-rounded, "SF Pro Rounded", -apple-system, "SF Arabic", system-ui, sans-serif' },
  { id: 'helvetica', name: 'Helvetica Neue', css: '"Helvetica Neue", Helvetica, Arial, "Geeza Pro", sans-serif' },
  { id: 'avenir', name: 'Avenir Next', css: '"Avenir Next", Avenir, -apple-system, "Geeza Pro", sans-serif' },
  { id: 'serif', name: 'New York', css: 'ui-serif, "New York", Georgia, "Times New Roman", "Geeza Pro", serif' },
  { id: 'mono', name: 'Monospace', css: 'ui-monospace, "SF Mono", Menlo, monospace' }
];

const HEX = /^#[0-9a-f]{6}$/i;

/** Lighten (amount > 0) or darken (amount < 0) a #rrggbb colour. */
export function shade(hex, amount) {
  const n = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const out = n.map(v => Math.round(amount >= 0 ? v + (255 - v) * amount : v * (1 + amount)));
  return '#' + out.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
}

/** The accent variables for a colour the person picked themselves. */
export function customAccent(hex, dark) {
  if (!HEX.test(hex || '')) return null;
  const a = accent(hex, shade(hex, -0.15), shade(hex, 0.18), shade(hex, 0.32));
  const out = a[dark ? 'dark' : 'light'];
  // text on the accent: white unless the colour is light (yellow, mint...)
  const ratio = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  out['on-accent'] = ratio('#141416', out.accent) >= ratio('#ffffff', out.accent) ? '#141416' : '#ffffff';
  return out;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Put a theme on the page. look: { accent: '#rrggbb' | '', backdrop: id, backdropImage: data URL, font: id }
 */
export function applyTheme(id, dark, look = {}) {
  const p = { ...palette(id, dark), ...(customAccent(look.accent, dark) || {}) };
  if (look.accent && HEX.test(look.accent)) {
    p['sb-active'] = p['accent-soft'];
    if (!themeById(id)[dark ? 'dark' : 'light']['sb-active-text']) p['sb-active-text'] = p['accent-strong'];
  }
  const root = document.documentElement;
  for (const [k, v] of Object.entries(p)) root.style.setProperty(`--${k}`, v);
  const font = FONTS.find(f => f.id === look.font) || FONTS[0];
  root.style.setProperty('--font', font.css);
  const bd = BACKDROPS.find(b => b.id === look.backdrop);
  let art = 'none';
  if (bd && bd.css) art = bd.css;
  else if (bd && bd.id === 'custom' && /^data:image\/(png|jpeg|webp);base64,/.test(look.backdropImage || '')) art = `linear-gradient(var(--sb-veil), var(--sb-veil)), url("${look.backdropImage}") center / cover no-repeat`;
  root.style.setProperty('--backdrop', art);
  document.body && document.body.classList.toggle('has-backdrop', art !== 'none');
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.theme = themeById(id).id;
  root.dataset.mode = dark ? 'dark' : 'light';
}
