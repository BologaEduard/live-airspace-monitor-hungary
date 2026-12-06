const paths = {
  search: '<circle cx="10.7" cy="10.7" r="6.2"/><path d="m15.4 15.4 4.1 4.1"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  record: '<circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/>',
  play: '<path d="m8 5 11 7-11 7Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h3v14H7zm7 0h3v14h-3z" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v6m0-10v.5"/>',
  route: '<path d="M5 18c0-7 14-5 14-12M3 18h4m10-12h4"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  warning: '<path d="m12 3 10 18H2Z"/><path d="M12 9v5m0 3v.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  thermometer: '<path d="M10 13.5V5a2 2 0 1 1 4 0v8.5a4 4 0 1 1-4 0Z"/><path d="M12 9v7"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18Z"/>',
  density: '<circle cx="12" cy="12" r="8.5" opacity=".35"/><circle cx="12" cy="12" r="5" opacity=".65"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  airspace: '<path d="M4 7l6-3 10 3v10l-6 3-10-3Z"/><path d="M10 4v13m4-10v13" opacity=".6"/>',
  airport: '<path d="M12 3v18M3 11l9-3 9 3M7 19l5-2 5 2"/>',
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.info}</svg>`;
}

export const planeIcon = '<svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true"><path d="M14.4 3.6c.2-1 1-1.6 1.6-1.6s1.4.6 1.6 1.6l1.1 9.4 10.1 6.2v2.5l-10.1-3.2-.5 7 3.4 2.5v1.8l-5.6-1.6-5.6 1.6V28l3.4-2.5-.5-7-10.1 3.2v-2.5L13.3 13Z"/></svg>';
export const unknownTrackIcon = '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="16" cy="16" r="6"/><circle cx="16" cy="16" r="1.5" fill="currentColor"/></svg>';
