'use strict';
/*
 * Among Us frontend replica server (zero dependencies, Node >= 18)
 *
 * - Serves the prebuilt WebGL client from ./public
 * - Reverse-proxies game traffic to the origin server:
 *     /ws (WebSocket upgrade), /api/*, /health, /workshop/*, /feedback (bug reports)
 *   so every replica shares the same Impostor rooms and Mod workshop.
 *
 * Env:
 *   PORT        listen port (default 3000; Render/Vercel set this)
 *   ORIGIN_URL  origin server (default https://among.us.hospitaldelninodif.gob.mx)
 *   HOST        listen host (default 0.0.0.0)
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ORIGIN = new URL(process.env.ORIGIN_URL || 'https://among.us.hospitaldelninodif.gob.mx');
const PUBLIC_DIR = path.join(__dirname, 'public');

const PROXY_PREFIXES = ['/ws', '/api/', '/workshop/', '/feedback/'];
const PROXY_EXACT = new Set(['/health', '/api/games', '/feedback']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/vnd.microsoft.icon',
  '.wasm': 'application/wasm',
  '.unityweb': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

function isProxyPath(urlPath) {
  return PROXY_EXACT.has(urlPath) || PROXY_PREFIXES.some((p) => urlPath.startsWith(p));
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

function proxyHeaders(req) {
  const headers = { ...req.headers };
  headers.host = ORIGIN.host;
  const ip = clientIp(req);
  const prior = req.headers['x-forwarded-for'];
  headers['x-forwarded-for'] = prior ? `${prior}, ${ip}` : ip;
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'http';
  headers['x-forwarded-host'] = req.headers.host || '';
  return headers;
}

function originRequestOptions(req) {
  return {
    protocol: ORIGIN.protocol,
    hostname: ORIGIN.hostname,
    port: ORIGIN.port || (ORIGIN.protocol === 'https:' ? 443 : 80),
    method: req.method,
    path: req.url,
    headers: proxyHeaders(req),
  };
}

function send502(res, err) {
  if (res.headersSent) { res.destroy(); return; }
  const body = JSON.stringify({ error: 'origin_unreachable', detail: String(err && err.message || err) });
  res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function proxyHttp(req, res) {
  const lib = ORIGIN.protocol === 'https:' ? https : http;
  const upstream = lib.request(originRequestOptions(req), (upRes) => {
    res.writeHead(upRes.statusCode, upRes.headers);
    upRes.pipe(res);
  });
  upstream.on('error', (err) => send502(res, err));
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head) {
  const lib = ORIGIN.protocol === 'https:' ? https : http;
  const upstream = lib.request(originRequestOptions(req));
  upstream.on('upgrade', (upRes, upSocket, upHead) => {
    const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}`];
    for (const [k, v] of Object.entries(upRes.headers)) {
      if (Array.isArray(v)) v.forEach((item) => lines.push(`${k}: ${item}`));
      else lines.push(`${k}: ${v}`);
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    if (upHead && upHead.length) socket.write(upHead);
    if (head && head.length) upSocket.write(head);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
    const closeBoth = () => { upSocket.destroy(); socket.destroy(); };
    upSocket.on('error', closeBoth);
    socket.on('error', closeBoth);
  });
  upstream.on('response', (upRes) => {
    // Origin refused the upgrade: relay its response and close.
    const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}`];
    for (const [k, v] of Object.entries(upRes.headers)) {
      if (Array.isArray(v)) v.forEach((item) => lines.push(`${k}: ${item}`));
      else lines.push(`${k}: ${v}`);
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    upRes.pipe(socket);
  });
  upstream.on('error', () => {
    try {
      socket.write('HTTP/1.1 502 Bad Gateway\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"error":"origin_unreachable"}');
    } catch (_) { /* socket already gone */ }
    socket.destroy();
  });
  upstream.end();
}

function acceptsEncoding(req, enc) {
  const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
  return ae.split(',').some((part) => {
    const [name, ...params] = part.trim().split(';');
    if (name !== enc && name !== '*') return false;
    return !params.some((p) => /q\s*=\s*0(\.0+)?$/.test(p.trim()));
  });
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403); res.end('Forbidden'); return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const isBuildAsset = rel.startsWith('/Build/');
  const cacheControl = (rel === '/index.html' || ext === '.json' || ext === '.webmanifest')
    ? 'no-cache'
    : isBuildAsset
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=86400';

  const brPath = filePath + '.br';
  const hasRaw = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  const hasBr = fs.existsSync(brPath);

  if (!hasRaw && !hasBr) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const headers = { 'Content-Type': contentType, 'Cache-Control': cacheControl, Vary: 'Accept-Encoding' };

  if (hasBr && acceptsEncoding(req, 'br')) {
    headers['Content-Encoding'] = 'br';
    headers['Content-Length'] = fs.statSync(brPath).size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(brPath).pipe(res);
  }

  if (hasRaw) {
    headers['Content-Length'] = fs.statSync(filePath).size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(filePath).pipe(res);
  }

  // Only the Brotli sidecar is bundled (large Build assets) and the client
  // does not accept Brotli: decompress on the fly.
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(brPath).pipe(zlib.createBrotliDecompress()).pipe(res);
}

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = new URL(req.url, 'http://localhost').pathname;
  } catch (_) {
    res.writeHead(400); res.end('Bad Request'); return;
  }

  if (urlPath === '/_health') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ status: 'ok', origin: ORIGIN.origin }));
    return;
  }

  if (isProxyPath(urlPath)) return proxyHttp(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405); res.end('Method Not Allowed'); return;
  }
  return serveStatic(req, res, urlPath);
});

server.on('upgrade', (req, socket, head) => {
  let urlPath;
  try {
    urlPath = new URL(req.url, 'http://localhost').pathname;
  } catch (_) {
    socket.destroy(); return;
  }
  if (isProxyPath(urlPath)) return proxyUpgrade(req, socket, head);
  socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  socket.destroy();
});

server.listen(PORT, HOST, () => {
  console.log(`amongus-frontend listening on http://${HOST}:${PORT}`);
  console.log(`proxying /ws /api/* /health /workshop/* -> ${ORIGIN.origin}`);
});
