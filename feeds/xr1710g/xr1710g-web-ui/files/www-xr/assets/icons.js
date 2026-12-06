import { svgEl } from './dom.js';

const PATHS = {
  wizard: 'M4 5h4v4H4zM10 7h10M4 15h4v4H4zM10 17h10M6 9v6',
  map: 'M14 5a2 2 0 1 1-4 0a2 2 0 1 1 4 0M7 19a2 2 0 1 1-4 0a2 2 0 1 1 4 0M21 19a2 2 0 1 1-4 0a2 2 0 1 1 4 0M12 7v4M12 11l-6.3 6.3M12 11l6.3 6.3',
  clients: 'M3 5h12v9H3zM6.5 18h5M9 14v4M18 8h3v11h-3z',
  mesh: 'M14 5a2 2 0 1 1-4 0a2 2 0 1 1 4 0M7 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0M21 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0M11 6.8L6 16.2M13 6.8l5 9.4M7 18h10',
  network: 'M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01',
  diag: 'M3 12h4l3-7 4 14 3-7h4',
  extension: 'M12 3l8 3v6c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  system: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
  sun: 'M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5',
  logout: 'M15 4h5v16h-5M10 8l-4 4 4 4M6 12h10',
  menu: 'M3 6h18M3 12h18M3 18h18',
  globe: 'M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
  port: 'M4 6h16v12H4zM8 18v-3h8v3M7 9v2M10 9v2M14 9v2M17 9v2',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  sysinfo: 'M4 4h16v16H4zM9 4v16M13 9h4M13 13h4'
};

export function icon(name, size = 18, stroke = 'currentColor', cls = '') {
  return svgEl('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke,
    'stroke-width': '1.8',
    'stroke-linecap': 'square',
    'stroke-linejoin': 'miter',
    'aria-hidden': 'true',
    class: cls || null
  }, svgEl('path', { d: PATHS[name] || PATHS.map }));
}

let logoSeq = 0;

// Brushed-metal tile with a blue signal mark. Colours come from app.css classes
// (.xr-logo-*), so the logo follows the light-blue and navy-night themes.
export function brandLogo(size = 30) {
  logoSeq += 1;
  const metal = `xr-logo-metal-${logoSeq}`;
  const blue = `xr-logo-blue-${logoSeq}`;
  return svgEl('svg', { class: 'xr-logo', width: size, height: size, viewBox: '0 0 30 30', fill: 'none', 'aria-hidden': 'true' },
    svgEl('defs', {},
      svgEl('linearGradient', { id: metal, x1: 0, y1: 0, x2: 0, y2: 1 },
        svgEl('stop', { offset: '0', class: 'xr-logo-m1' }),
        svgEl('stop', { offset: '0.46', class: 'xr-logo-m2' }),
        svgEl('stop', { offset: '0.54', class: 'xr-logo-m3' }),
        svgEl('stop', { offset: '1', class: 'xr-logo-m4' })
      ),
      svgEl('linearGradient', { id: blue, x1: 0, y1: 0, x2: 0, y2: 1 },
        svgEl('stop', { offset: '0', class: 'xr-logo-b1' }),
        svgEl('stop', { offset: '1', class: 'xr-logo-b2' })
      )
    ),
    svgEl('rect', { x: 1, y: 1, width: 28, height: 28, rx: 8, fill: `url(#${metal})`, class: 'xr-logo-edge', 'stroke-width': 1 }),
    svgEl('path', { d: 'M6.9 12.9a11.5 11.5 0 0 1 16.2 0M9.3 15.3a8 8 0 0 1 11.4 0M11.8 17.8a4.5 4.5 0 0 1 6.4 0', stroke: `url(#${blue})`, 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
    svgEl('circle', { cx: 15, cy: 21.2, r: 1.9, fill: `url(#${blue})` })
  );
}

export function rj45Icon() {
  return svgEl('svg', { width: 52, height: 42, viewBox: '0 0 52 42', 'aria-hidden': 'true' },
    svgEl('rect', { x: 1, y: 1, width: 50, height: 40, rx: 2, fill: '#0B0C0E', stroke: '#4A5058', 'stroke-width': 1.5 }),
    svgEl('path', { d: 'M10 8h32v20h-8v6H18v-6h-8z', fill: '#050607', stroke: '#2E333A', 'stroke-width': 1 }),
    svgEl('path', { d: 'M15 10v5M19 10v5M23 10v5M27 10v5M31 10v5M35 10v5', stroke: '#B8902E', 'stroke-width': 1.4 })
  );
}

export function routerIllustration() {
  return svgEl('svg', { width: 84, height: 64, viewBox: '0 0 84 64', fill: 'none', 'aria-hidden': 'true' },
    svgEl('rect', { x: 4, y: 30, width: 76, height: 26, rx: 2, stroke: 'var(--text-1)', 'stroke-width': 1.8 }),
    svgEl('path', { d: 'M18 30V10M42 30V4M66 30V10', stroke: 'var(--text-3)', 'stroke-width': 1.8, 'stroke-linecap': 'square' }),
    svgEl('rect', { x: 12, y: 40, width: 5, height: 3, fill: 'var(--ok)' }),
    svgEl('rect', { x: 21, y: 40, width: 5, height: 3, fill: 'var(--ok)' }),
    svgEl('rect', { x: 30, y: 40, width: 5, height: 3, fill: 'var(--ok)' }),
    svgEl('rect', { x: 39, y: 40, width: 5, height: 3, fill: 'var(--line-ctl)' }),
    svgEl('path', { d: 'M54 46h20M54 50h20', stroke: 'var(--line-ctl)', 'stroke-width': 1.5 })
  );
}
