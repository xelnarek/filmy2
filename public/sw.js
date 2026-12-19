const CACHE_NAME = 'kapi-studio-shell-v11';
const TRANSFORMERS_CACHE = 'transformers-cache';
const APP_BASE = new URL('./', self.location.href);
const APP_URL = APP_BASE.toString();
const CORE_URLS = [
  APP_URL,
  new URL('manifest.webmanifest', APP_BASE).toString(),
  new URL('icon.svg', APP_BASE).toString()
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('kapi-studio-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isAiRuntimeOrModelUrl(url) {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (
    host === 'huggingface.co' ||
    host.endsWith('.huggingface.co') ||
    host.endsWith('.hf.co') ||
    host === 'cdn.jsdelivr.net'
  ) {
    return (
      path.includes('.onnx') ||
      path.includes('.wasm') ||
      path.includes('.mjs') ||
      path.includes('tokenizer') ||
      path.includes('config.json') ||
      path.includes('preprocessor_config.json') ||
      path.includes('generation_config.json')
    );
  }
  return false;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cache ONNX Runtime WASM/MJS binaries & HuggingFace model assets for full offline PWA support
  if (url.origin !== self.location.origin) {
    if (!isAiRuntimeOrModelUrl(url)) return;
    // Transformers.js uses this same Cache API store through env.cacheKey.
    // Keeping a second runtime cache here duplicated every large ONNX model file.
    event.respondWith(
      caches.open(TRANSFORMERS_CACHE).then(async (modelCache) => {
        const cached = await modelCache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.status === 200) {
          modelCache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  if (url.pathname.includes('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(APP_URL, copy));
          }
          return response;
        })
        .catch(async () => (await caches.match(request)) || (await caches.match(APP_URL)))
    );
    return;
  }

  const isStaticAsset =
    ['script', 'style', 'font', 'image', 'worker'].includes(request.destination) ||
    /\.(?:wasm|mjs|js|css|svg|png|webp|woff2?)$/i.test(url.pathname);
  if (!isStaticAsset) return;

  event.respondWith(
    caches.match(request).then(async (cached) => {
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.status === 200 && response.type === 'basic') {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      }
      return response;
    })
  );
});
