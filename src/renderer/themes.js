// Colour themes. Each has a light and a dark palette; the app picks one from the
// Light / Dark / Match Mac setting. Values become CSS variables on <html>.

const base = {
  light: {
    bg: '#ffffff', panel: '#ffffff', raised: '#ffffff', hover: 'rgba(20,22,28,.045)',
    border: '#e6e7ea', 'border-strong': '#d5d7dc', text: '#1b1c1f', muted: '#676c75', faint: '#9a9ea6',
    star: '#f2a516', danger: '#d6453d', ok: '#1f9d6b', 'on-accent': '#ffffff',
    shadow: '0 10px 40px rgba(20,15,10,.16), 0 2px 8px rgba(20,15,10,.06)'
  },
  dark: {
    bg: '#17191e', panel: '#17191e', raised: '#1f2228', hover: 'rgba(255,255,255,.05)',
    border: '#262a31', 'border-strong': '#333842', text: '#eceef1', muted: '#a0a6b0', faint: '#6f7680',
    star: '#f5b83d', danger: '#ef6a62', ok: '#3fbf8a', 'on-accent': '#ffffff',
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
    id: 'barid', name: 'Barid', note: 'Warm and calm',
    ...merge(accent('#e2662f', '#c9531f', '#f0844f', '#ff9a68'), {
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
      light: { sidebar: '#16223a', 'sb-text': '#e8edf7', 'sb-muted': '#9aa8c2', 'sb-faint': '#6f7f9c', 'sb-hover': 'rgba(255,255,255,.07)', 'sb-active': 'rgba(91,141,255,.22)', 'sb-active-text': '#ffffff', 'sb-border': '#22304d' },
      dark: { sidebar: '#0d1424', bg: '#121a2b', panel: '#121a2b', raised: '#18223a', border: '#1f2a42', 'border-strong': '#2b3856' }
    })
  },
  {
    id: 'emerald', name: 'Emerald', note: 'Fresh green',
    ...merge(accent('#0f9d6e', '#0b8059', '#2fc48f', '#5ad8a9'), {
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
      light: { bg: '#fbf8f2', panel: '#fbf8f2', raised: '#ffffff', sidebar: '#f1ebdf', border: '#e6decf', 'border-strong': '#d8cdb8', text: '#2a241b', muted: '#776c5c' },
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

export function applyTheme(id, dark) {
  const p = palette(id, dark);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(p)) root.style.setProperty(`--${k}`, v);
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.theme = themeById(id).id;
}
