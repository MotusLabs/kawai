// Which page loads the PWA service worker routes, consumed by `vite.config.ts`
// (Workbox `runtimeCaching`) at the repository root, outside src/; tsconfig
// includes vite.config.ts, so a broken import fails typecheck.
//
// Page loads go to the network first and fall back to the precached shell
// only when the network fails. A cache-first shell hid the auth proxy: after
// the session expired, a reload opened a cached page whose socket was
// refused, with no login prompt, and the login callback below never reached
// the proxy, so it never set its cookie and the page kept reconnecting until
// a hard reload bypassed the worker.

/**
 * Whether the worker routes this request as a page load. Requests it declines
 * go straight to the network, untouched by the worker.
 *
 * Workbox writes this function's source into sw.js, so it must stay
 * self-contained: no imports, no references outside its own body.
 */
export function isWorkerPageLoad({ request, url }: { request: Request; url: URL }): boolean {
  if (request.mode !== 'navigate') return false
  // The server's HTTP routes and the WebSocket endpoint are never the app shell.
  if (/^\/(?:api|ws)(?:\/|$)/.test(url.pathname)) return false
  // The Coder app proxy finishes a login by navigating back to the app with
  // this parameter and sets its session cookie on that response: the worker
  // must not answer it, even with the shell when the network fails.
  return !/[?&]coder_application_connect_api_key=/.test(url.search)
}
