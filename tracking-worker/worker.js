// Barid open-tracking pixel server (Cloudflare Worker + KV).
//
//   GET /p/<id>.gif   -> records an open, returns a 1x1 transparent GIF
//   GET /opens/<id>   -> JSON list of opens (needs header x-barid-key)
//
// Bind a KV namespace as TRACKING and set a secret TRACKING_KEY.
// Deploy: see README.md in this folder.

const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pixel = url.pathname.match(/^\/p\/([A-Za-z0-9_-]{8,64})\.gif$/);
    if (pixel) {
      const id = pixel[1];
      const record = async () => {
        const key = 'open:' + id;
        const existing = JSON.parse((await env.TRACKING.get(key)) || '[]');
        existing.push({
          at: Date.now(),
          ua: (request.headers.get('user-agent') || '').slice(0, 200),
          country: (request.cf && request.cf.country) || ''
        });
        await env.TRACKING.put(key, JSON.stringify(existing.slice(-100)), { expirationTtl: 60 * 60 * 24 * 180 });
      };
      if (ctx && ctx.waitUntil) ctx.waitUntil(record()); else await record();
      return new Response(GIF, {
        headers: {
          'content-type': 'image/gif',
          'cache-control': 'no-store, no-cache, must-revalidate, private',
          'pragma': 'no-cache'
        }
      });
    }
    const opens = url.pathname.match(/^\/opens\/([A-Za-z0-9_-]{8,64})$/);
    if (opens) {
      if (!env.TRACKING_KEY || request.headers.get('x-barid-key') !== env.TRACKING_KEY) {
        return new Response('unauthorized', { status: 401 });
      }
      const list = JSON.parse((await env.TRACKING.get('open:' + opens[1])) || '[]');
      return Response.json({ id: opens[1], opens: list });
    }
    if (url.pathname === '/oauth/yahoo') {
      // Yahoo requires an https redirect URI; bounce the code back to the
      // loopback listener Barid opened. The local port rides in `state`
      // as "<port>.<random>" and is validated here.
      const state = url.searchParams.get('state') || '';
      const port = Number(state.split('.')[0]);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return new Response('bad state', { status: 400 });
      }
      const back = new URL(`http://127.0.0.1:${port}/callback`);
      for (const [k, v] of url.searchParams) back.searchParams.set(k, v);
      return Response.redirect(back.toString(), 302);
    }
    if (url.pathname === '/health') return Response.json({ ok: true, app: 'barid-tracking' });
    return new Response('not found', { status: 404 });
  }
};
