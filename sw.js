const CACHE = 'lingua-ai-v8'
const STATE_CACHE = 'lingua-state'
const CORE = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png']

/* GitHub Pages не отдаёт защитные заголовки, поэтому к страницам их добавляет сам сайт (со второго открытия).
   Основная политика (CSP) встроена в страницу, см. vite.config.ts; frame-ancestors в <meta> браузеры не читают. */
const PAGE_HEADERS = {
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
}
function guarded(response) {
  /* Переадресацию (/quiz → /quiz/) отдаём как есть: её тело браузер не раскрывает */
  if (response.type === 'opaqueredirect' || response.redirected || response.status < 200) return response
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(PAGE_HEADERS)) headers.set(name, value)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== STATE_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/download/')) return

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then((response) => {
      if (response.ok && response.type === 'basic' && (response.headers.get('content-type') || '').includes('text/html')) {
        const copy = response.clone()
        void caches.open(CACHE).then((cache) => cache.put('/index.html', copy))
      }
      return guarded(response)
    }).catch(async () => { const saved = await caches.match('/index.html'); return saved ? guarded(saved) : Response.error() }))
    return
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((cached) => {
      if (cached) return cached
      return fetch(request).then((response) => {
        /* Во время деплоя вместо нового файла может прийти HTML-страница — её в кэш не кладём,
           иначе сайт так и останется без стилей. */
        const type = response.headers.get('content-type') || ''
        if (response.ok && !type.includes('text/html')) {
          const copy = response.clone()
          void caches.open(CACHE).then((cache) => cache.put(request, copy))
        }
        return response
      })
    }))
  }
})

/* ───── Ежедневное напоминание (periodic background sync в установленном приложении) ───── */
const dayKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

/* Лина звонит: в течение часа после выбранного времени (точнее браузер не умеет) */
async function maybeCall() {
  const cache = await caches.open(STATE_CACHE)
  const response = await cache.match('/__lingua-state')
  const state = response ? await response.json() : null
  if (!state || !state.call || !state.call.on) return
  const now = new Date()
  const [h, m] = String(state.call.time).split(':').map(Number)
  const passed = now.getHours() * 60 + now.getMinutes() - (h * 60 + m)
  const rung = await cache.match('/__lingua-rung')
  if (passed < 0 || passed > 90 || (rung && await rung.text() === dayKey(now))) return
  await cache.put('/__lingua-rung', new Response(dayKey(now)))
  await self.registration.showNotification('Лина звонит', {
    body: 'Три минуты английского. Ответишь?', icon: '/icon-192.png', badge: '/icon-192.png',
    tag: 'lina-call', requireInteraction: true, vibrate: [300, 150, 300, 150, 300], data: { url: '/call' },
  })
}

async function maybeRemind() {
  const cache = await caches.open(STATE_CACHE)
  const response = await cache.match('/__lingua-state')
  if (!response) return
  const state = await response.json()
  if (!state.on) return
  const now = new Date()
  const [h, m] = String(state.time || '19:00').split(':').map(Number)
  const today = dayKey(now)
  const due = now.getHours() > h || (now.getHours() === h && now.getMinutes() >= m)
  if (!due || state.lastStudyDay === today || state.sent === today) return
  await cache.put('/__lingua-state', new Response(JSON.stringify({ ...state, sent: today }), { headers: { 'content-type': 'application/json' } }))
  await self.registration.showNotification('LINGUA AI', {
    body: 'Лина ждёт вас! 5 минут английского — и серия продолжается 🔥',
    icon: '/icon-192.png', badge: '/icon-192.png', tag: 'lingua-reminder',
  })
}

/* ───── Push с сервера: приходит, даже когда сайт закрыт ───── */
self.addEventListener('push', (event) => {
  let message = {}
  try { message = event.data ? event.data.json() : {} } catch { /* покажем общий текст */ }
  event.waitUntil(self.registration.showNotification(String(message.title || 'LINGUA AI'), {
    body: String(message.body || 'Лина ждёт вас!'),
    icon: '/icon-192.png', badge: '/telegram/badge.png', tag: String(message.tag || 'lingua-reminder'), renotify: true,
    data: { url: typeof message.url === 'string' && /^\/(?!\/)/.test(message.url) ? message.url : '/' },
  }))
})

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'lingua-reminder') event.waitUntil(Promise.all([maybeCall(), maybeRemind()]))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const url = (event.notification.data && event.notification.data.url) || '/'
    const open = list.find((client) => 'focus' in client)
    if (open) { if (url === '/call') open.postMessage({ type: 'lina-call' }); else if (url !== '/') open.postMessage({ type: 'open', url }); return open.focus() }
    return self.clients.openWindow(url)
  }))
})
