/* Pallet Stacker offline helper (service worker).
 *
 * Used only when the app is opened from a web address (https://, or http://localhost); a browser never runs it
 * for index.html opened as a file. After one visit it keeps a copy of every file, so the app opens and works with
 * no internet, and tablets and phones can install it to their home screen.
 *
 * The app's own files come fresh from the web whenever it answers within 3 seconds, so updates show up straight
 * away; with no connection (or a very slow one) the kept copy is used. The Google font is kept after the first
 * visit; without it the app uses the device's own font. Add any new file the app needs to FILES below. */
const VERSION = 'pallet-stacker-1';
const FONTS = 'pallet-stacker-fonts';
const FILES = [
  './', 'index.html', 'css/styles.css', 'js/packer.js', 'js/viewer3d.js', 'js/app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const WAIT_MS = 3000;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    .then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== FONTS).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (FONT_HOSTS.includes(url.hostname)) e.respondWith(font(req));
  else if (url.origin === self.location.origin) e.respondWith(fresh(req));
});

const late = ms => new Promise(resolve => setTimeout(resolve, ms));

// The app's own files: the web's copy if it comes within WAIT_MS (and keep it), otherwise the kept copy.
async function fresh(req) {
  const cache = await caches.open(VERSION);
  const net = fetch(req).then(res => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  net.catch(() => { /* offline: handled below */ });
  try {
    const res = await Promise.race([net, late(WAIT_MS)]);
    if (res) return res;
  } catch (err) { /* no connection */ }
  const kept = await cache.match(req, { ignoreSearch: true }) ||
    (req.mode === 'navigate' ? await cache.match('index.html') : undefined);
  return kept || net; // nothing kept: wait for the web after all
}

// The Google font: the kept copy if there is one; otherwise the web's, if it comes within WAIT_MS. The font's
// stylesheet would hold up the page on a dead connection, so give up on it then (the device font is used).
async function font(req) {
  const cache = await caches.open(FONTS);
  const kept = await cache.match(req);
  if (kept) return kept;
  const net = fetch(req).then(res => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
    return res;
  });
  net.catch(() => { /* offline: handled below */ });
  try {
    const res = await Promise.race([net, late(WAIT_MS)]);
    if (res) return res;
  } catch (err) { /* no connection */ }
  return new Response('', { status: 200, headers: { 'Content-Type': req.destination === 'style' ? 'text/css' : 'font/woff2' } });
}
