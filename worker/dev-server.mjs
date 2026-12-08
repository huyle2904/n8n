/**
 * Zero-dependency local Node.js dev server for the Brief2Quote Cloudflare Worker.
 * Serves `worker/src/index.js` on http://127.0.0.1:8787 using Node's built-in
 * `node:http`, Web `Request`/`Response`, live SSE chunk streaming, an in-memory KV
 * shim (`QUOTA_KV`), and reads `GEMINI_API_KEY` from `worker/.dev.vars`.
 *
 * Run: npm run worker:dev
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from './src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_VARS_PATH = path.join(__dirname, '.dev.vars');
const HOST = process.env.WORKER_HOST || '127.0.0.1';
const PORT = Number(process.env.WORKER_PORT || 8787);

function loadDevVars(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const content = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) vars[key] = val;
  }
  return vars;
}

export function createMemoryKv() {
  const store = new Map();
  return {
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key, value, options = {}) {
      const ttlSec = Number(options?.expirationTtl || 0);
      const expiresAt = ttlSec > 0 ? Date.now() + ttlSec * 1000 : null;
      store.set(key, { value: String(value), expiresAt });
    },
    clear() {
      store.clear();
    },
  };
}

function readNodeBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function startDevServer({ port = PORT, host = HOST, envOverrides = {} } = {}) {
  const fileVars = loadDevVars(DEV_VARS_PATH);
  const quotaKv = createMemoryKv();

  const env = {
    GEMINI_MODEL: 'gemini-2.5-flash-lite',
    RATE_LIMIT_PER_MIN: process.env.RATE_LIMIT_PER_MIN || '5',
    DAILY_CAP: process.env.DAILY_CAP || '300',
    MAX_BRIEF_CHARS: '4000',
    MAX_TOOL_ROUNDS: '6',
    REQUEST_TIMEOUT_MS: '25000',
    ...fileVars,
    ...envOverrides,
    QUOTA_KV: quotaKv,
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = `http://${host}:${port}${req.url || '/'}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else if (v !== undefined) {
          headers.set(k, v);
        }
      }
      if (!headers.has('cf-connecting-ip')) {
        headers.set('cf-connecting-ip', req.socket.remoteAddress || '127.0.0.1');
      }

      const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes((req.method || 'GET').toUpperCase());
      const bodyBuffer = hasBody ? await readNodeBody(req) : undefined;
      const webReq = new Request(url, {
        method: req.method,
        headers,
        body: hasBody && bodyBuffer.length > 0 ? bodyBuffer : undefined,
      });

      const pendingPromises = [];
      const ctx = {
        waitUntil(p) {
          pendingPromises.push(Promise.resolve(p).catch(() => {}));
        },
      };

      const webResp = await worker.fetch(webReq, env, ctx);

      const outHeaders = {};
      webResp.headers.forEach((value, key) => {
        outHeaders[key] = value;
      });
      res.writeHead(webResp.status, outHeaders);

      if (webResp.body) {
        const reader = webResp.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
      }
      res.end();
      await Promise.allSettled(pendingPromises);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ code: 'DEV_SERVER_ERROR', message: err?.message || 'Internal dev server error' }));
    }
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const keyStatus = env.GEMINI_API_KEY ? 'configured from worker/.dev.vars' : 'NOT SET (create worker/.dev.vars)';
      console.log(`Brief2Quote local Worker listening on http://${host}:${port} (GEMINI_API_KEY: ${keyStatus})`);
      resolve({ server, quotaKv, env });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startDevServer();
}
