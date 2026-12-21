// The page loads the PWA service worker must leave to the network instead of
// answering from its precached index.html. Consumed by `vite.config.ts` (the
// Workbox `navigateFallbackDenylist`) at the repository root, outside src/;
// tsconfig includes vite.config.ts, so a broken import fails typecheck.
// Workbox tests each pattern against the URL's pathname + search.

export const SERVICE_WORKER_NAVIGATION_DENYLIST: readonly RegExp[] = [
  // The server's HTTP routes and the WebSocket endpoint.
  /^\/api(?:\/|$)/,
  /^\/ws(?:\/|$)/,
  // The Coder app proxy finishes a login by navigating back to the app with
  // this parameter and sets its session cookie on that response. Answered
  // from the precache, the page would lack the cookie and its socket would be
  // refused until a hard reload bypassed the worker.
  /[?&]coder_application_connect_api_key=/,
]

/** Whether the service worker leaves this navigation to the network. */
export function bypassesServiceWorkerShell(url: URL): boolean {
  const pathAndSearch = url.pathname + url.search
  return SERVICE_WORKER_NAVIGATION_DENYLIST.some((pattern) => pattern.test(pathAndSearch))
}
