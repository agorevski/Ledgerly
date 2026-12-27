export const TOOLS = __DOCUMENT_TOOLS__

/**
 * The service worker keeps these files for offline use, but only for a page it controls.
 * On the very first visit it may still be installing, so give it a moment.
 */
export const readyToCache = async (waitMs = 8000): Promise<void> => {
  const sw = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker
  if (!sw || sw.controller || !(await sw.getRegistration().catch(() => undefined))) return
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      sw.removeEventListener('controllerchange', done)
      resolve()
    }
    const timer = setTimeout(done, waitMs)
    sw.addEventListener('controllerchange', done)
    if (sw.controller) done()
  })
}

/** Fetches files a later scan may need offline, and drops tools left by older versions of the app. */
export const keepForOffline = async (urls: string[]): Promise<void> => {
  if (typeof caches === 'undefined' || !navigator.serviceWorker?.controller) return
  await Promise.allSettled(urls.map(async (url) => { if (!(await caches.match(url))) await (await fetch(url)).arrayBuffer() }))
  const cache = await caches.open('ledgerly-document-tools')
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith(TOOLS.pdfjs) && !pathname.startsWith(TOOLS.tesseract)) await cache.delete(request)
  }
}
