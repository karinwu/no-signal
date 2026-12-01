// The production server: the app's static files, plus published map data from R2 at /data/*.
// Serving data from the app's own origin means no CORS rules and no rate-limited r2.dev URL.

interface Env {
  ASSETS: Fetcher;
  DATA: R2Bucket;
}

const CONTENT_TYPES: Record<string, string> = {
  pmtiles: 'application/vnd.pmtiles',
  geojson: 'application/geo+json',
};

async function serveData(request: Request, env: Env, key: string): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  if (!key || key.includes('..')) return new Response('Not found', { status: 404 });

  const hasRange = request.headers.has('Range');
  let object: R2Object | R2ObjectBody | null;
  try {
    object = await env.DATA.get(key, { range: request.headers, onlyIf: request.headers });
  } catch {
    // R2 rejects a range it cannot satisfy.
    const head = await env.DATA.head(key);
    return new Response('Range not satisfiable', { status: 416, headers: head ? { 'Content-Range': `bytes */${head.size}` } : {} });
  }
  if (!object) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Type', CONTENT_TYPES[key.split('.').pop() ?? ''] ?? 'application/octet-stream');
  // Short browser caching; the ETag tells the downloader if an archive was republished mid-save.
  headers.set('Cache-Control', 'public, max-age=300');

  if (!('body' in object)) {
    // A precondition (If-Match / If-None-Match) failed.
    return new Response(null, { status: request.headers.has('If-None-Match') ? 304 : 412, headers });
  }

  const start = /^bytes=(\d+)-/.exec(request.headers.get('Range') ?? '')?.[1];
  if (start !== undefined && Number(start) >= object.size) {
    return new Response('Range not satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${object.size}` } });
  }
  const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (hasRange && range) {
    const offset = range.suffix !== undefined ? object.size - range.suffix : (range.offset ?? 0);
    const length = range.suffix ?? range.length ?? object.size - offset;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('Content-Length', String(length));
    return new Response(request.method === 'HEAD' ? null : object.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(object.size));
  return new Response(request.method === 'HEAD' ? null : object.body, { status: 200, headers });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/data/')) return serveData(request, env, decodeURIComponent(url.pathname.slice('/data/'.length)));
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
