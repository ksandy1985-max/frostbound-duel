const scope = new URL(self.registration.scope);
const workerRelease = new URL(self.location.href).searchParams.get('release') || 'v3D-0.5.4';
const cachePrefix = `embersigil:${scope.pathname}:`;
const cacheName = cachePrefix + workerRelease;
const documentURL = new URL('embersigil-3d.html', scope);
const assetPaths = new Set();
const versionedModels = new Set();
let cacheOpening;
let pruning;

function addAssets(directory, names, extension) {
  for (const name of names) {
    const path = new URL(`public/${directory}/${name}.${extension}`, scope).pathname;
    assetPaths.add(path);
    assetPaths.add(path + '.b64');
    if (directory === 'models') {
      versionedModels.add(path);
      versionedModels.add(path + '.b64');
    }
  }
}

addAssets('models', [
  'enemy_astrolabe', 'enemy_balto', 'enemy_vera', 'hero_aelyra', 'hero_soren', 'hero_tank',
], 'glb');
addAssets('models/props', ['celestial_brazier', 'floating_celestial_arch', 'floating_rune_monolith'], 'glb');
addAssets('textures', [
  'astrolabe_floor', 'astrolabe_height_mask', 'astrolabe_rim_side', 'cloud_sea_layer',
  'skill_icons_grid', 'skybox_clouds', 'skybox_embers',
], 'webp');

function isDocument(url) {
  return url.origin === scope.origin && url.pathname === documentURL.pathname;
}

function isAsset(url) {
  return url.origin === scope.origin && assetPaths.has(url.pathname) && (
    !url.search || (versionedModels.has(url.pathname) && url.search === `?rev=${workerRelease}`)
  );
}

function pruneOldCaches() {
  return pruning ??= caches.keys().then(names => Promise.all(
    names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)),
  )).catch(() => {});
}

async function openCache() {
  if (self.registration.active?.scriptURL !== self.location.href) return null;
  return cacheOpening ??= pruneOldCaches().then(() => caches.open(cacheName)).catch(() => null);
}

async function readCache(cache, key) {
  try { return await cache?.match(key, { ignoreVary: true }); }
  catch { return undefined; }
}

function storeResponse(cache, key, response, document) {
  if (cache && response.status === 200 && !response.redirected && response.type !== 'opaque') {
    const type = response.headers.get('Content-Type') || '';
    const html = /(?:text\/html|application\/xhtml\+xml)/i.test(type);
    if (document === html) return cache.put(key, response.clone()).catch(() => {});
  }
}

async function navigate(request) {
  const cache = await openCache();
  let error;
  try {
    // Revalidate even while Pages' short HTTP cache is fresh so a release can register its own worker.
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.status < 500) {
      return { response, saved: storeResponse(cache, documentURL.href, response, true) };
    }
    error = response;
  } catch {}
  return { response: await readCache(cache, documentURL.href) || error || Response.error() };
}

async function loadAsset(request) {
  const cache = await openCache();
  if (request.cache === 'reload') {
    await cache?.delete(request.url).catch(() => {});
  } else {
    const stored = await readCache(cache, request.url);
    if (stored) return { response: stored };
  }
  // Reused URL names can still point to an older release in the browser's HTTP cache.
  const response = await fetch(request, { cache: 'reload' });
  return { response, saved: storeResponse(cache, request.url, response, false) };
}

async function adoptHttpCache(addresses) {
  const cache = await openCache();
  if (!cache) return;
  await Promise.all(addresses.map(async address => {
    const url = new URL(address, scope);
    if (url.href !== documentURL.href && !isAsset(url)) return;
    if (await readCache(cache, url.href)) return;
    try {
      // Pick up the first navigation and any requests started before activation without
      // issuing another network request. A cache miss can wait for normal navigation.
      const response = await fetch(url.href, { cache: 'only-if-cached', mode: 'same-origin' });
      await storeResponse(cache, url.href, response, url.href === documentURL.href);
    } catch {}
  }));
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    await pruneOldCaches();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('Range')) return;
  const url = new URL(request.url);
  const document = request.mode === 'navigate' && isDocument(url);
  if (!document && !isAsset(url)) return;

  const task = document ? navigate(request) : loadAsset(request);
  event.respondWith(task.then(({ response }) => response));
  event.waitUntil(task.then(({ saved }) => saved).catch(() => {}));
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'embersigil-remember-startup' || !event.source?.url) return;
  if (!isDocument(new URL(event.source.url))) return;
  const addresses = Array.isArray(event.data.assets) ? event.data.assets.slice(0, assetPaths.size) : [];
  event.waitUntil(adoptHttpCache([documentURL.href, ...addresses.filter(address => {
    if (typeof address !== 'string') return false;
    try { return isAsset(new URL(address)); }
    catch { return false; }
  })]));
});
