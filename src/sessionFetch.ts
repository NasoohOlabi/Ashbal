// WebKit can send Origin: null for a same-origin-mode POST on a no-referrer
// page. Use the browser's regular POST mode only after pinning the destination
// to this window. Never follow a redirect with credentials or edit headers.
export async function sessionFetch(
  url: string,
  init: RequestInit,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const origin = window.location.origin
  const target = new URL(url, origin)
  if (
    (target.protocol !== 'https:' && target.protocol !== 'http:') ||
    target.origin !== origin ||
    target.username ||
    target.password
  ) {
    throw new TypeError('Expected a same-origin session request')
  }
  if (init.method !== 'POST' && init.method !== 'GET') {
    throw new TypeError('Expected a GET or POST session request')
  }
  return send(target.href, {
    ...init,
    credentials: 'same-origin',
    mode: init.method === 'POST' ? 'cors' : 'same-origin',
    referrerPolicy: 'no-referrer',
    redirect: init.redirect === 'manual' ? 'manual' : 'error',
  })
}
