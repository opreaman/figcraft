import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { initializeApp as initializeAdminApp, getApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue } from 'firebase-admin/firestore';
import { MCP_TOOLS, dispatchMcpTool } from './mcp-tools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const FIGCRAFT_DIR = path.join(PUBLIC_DIR, 'figcraft');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const ALLOWED_OWNER_EMAIL = (process.env.ALLOWED_OWNER_EMAIL || 'opreagraphics@gmail.com').toLowerCase();

const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);

const adminApp =
  getApps().length > 0
    ? getApps()[0]
    : initializeAdminApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// Runtime state (single instance max=1 on Cloud Run)
const startedAt = Date.now();
const activeClients = new Map(); // ownerId -> { ws, connectedAt, lastPongAt, docName, sessionId }
const pendingRpcs = new Map(); // rpcId -> { resolve, reject, timer, startedAt, toolName }
const tokenCache = new Map(); // tokenHash -> { ownerId, expiresAt }

const metrics = {
  wsConnectionsTotal: 0,
  wsDisconnectsTotal: 0,
  mcpRequestsTotal: 0,
  mcpToolCallsTotal: 0,
  mcpToolErrorsTotal: 0,
  latenciesMs: [],
};

function recordLatency(ms) {
  metrics.latenciesMs.push(ms);
  if (metrics.latenciesMs.length > 200) {
    metrics.latenciesMs.shift();
  }
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function setCorsHeaders(res, req) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version'
  );
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, MCP-Protocol-Version');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function extractBearer(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) {
    return apiKey.trim();
  }
  return '';
}

async function verifyOwnerFirebaseToken(idToken) {
  if (!idToken) {
    throw Object.assign(new Error('Отсутствует токен авторизации Google'), { statusCode: 401 });
  }
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch (err) {
    console.error('verifyIdToken failed:', err?.code || 'unknown', err?.message || err);
    throw Object.assign(new Error('Недействительный или истёкший токен входа'), { statusCode: 401 });
  }
  const email = (decoded.email || '').toLowerCase();
  if (!decoded.email_verified || email !== ALLOWED_OWNER_EMAIL) {
    throw Object.assign(new Error('Доступ разрешён только владельцу холста'), { statusCode: 403 });
  }
  return decoded;
}

async function verifyMcpToken(rawToken) {
  if (!rawToken || !rawToken.startsWith('fc_') || rawToken.length < 24) {
    return null;
  }
  const hash = sha256Hex(rawToken);
  const cached = tokenCache.get(hash);
  if (cached && cached.expiresAt > Date.now()) {
    return { ownerId: cached.ownerId, tokenHash: hash };
  }

  const snap = await adminDb.collection('mcp_tokens').doc(hash).get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data || data.revoked === true || typeof data.ownerId !== 'string') {
    tokenCache.delete(hash);
    return null;
  }

  tokenCache.set(hash, { ownerId: data.ownerId, expiresAt: Date.now() + 30_000 });
  // Best-effort lastUsedAt update (non-blocking)
  snap.ref.update({ lastUsedAt: FieldValue.serverTimestamp() }).catch(() => {});
  return { ownerId: data.ownerId, tokenHash: hash };
}

function sendRpcToOwner(ownerId, payload, timeoutMs = 25_000) {
  const client = activeClients.get(ownerId);
  if (!client || client.ws.readyState !== 1) {
    return Promise.reject(
      new Error(
        'Вкладка FigCraft сейчас не подключена. Откройте веб-приложение в XeOS, войдите в Google-аккаунт и дождитесь зелёного индикатора «MCP подключён».'
      )
    );
  }

  const rpcId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRpcs.delete(rpcId);
      reject(
        new Error(
          'Таймаут ожидания ответа от вкладки FigCraft (25 с). Убедитесь, что вкладка открыта на экране телефона (iOS приостанавливает свёрнутые вкладки).'
        )
      );
    }, timeoutMs);

    pendingRpcs.set(rpcId, {
      resolve,
      reject,
      timer,
      startedAt: Date.now(),
    });

    try {
      client.ws.send(JSON.stringify({ type: 'rpc', id: rpcId, ...payload }));
    } catch (err) {
      clearTimeout(timer);
      pendingRpcs.delete(rpcId);
      reject(new Error(`Не удалось отправить команду на холст: ${err.message}`));
    }
  });
}

function resolveSafe(baseDir, reqPath) {
  const decoded = decodeURIComponent(reqPath.split('?')[0]);
  const rel = decoded.replace(/^\/+/, '');
  const full = path.resolve(baseDir, rel);
  if (!full.startsWith(path.resolve(baseDir) + path.sep) && full !== path.resolve(baseDir)) {
    return null;
  }
  return full;
}

function serveStaticFile(req, res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);
  const isHashedAsset =
    filePath.endsWith('.wasm.bin') ||
    (ext === '.js' && /-[0-9a-f]{8,}\.js$/i.test(path.basename(filePath)));

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

async function handleApiTokens(req, res, urlObj) {
  let owner;
  try {
    owner = await verifyOwnerFirebaseToken(extractBearer(req));
  } catch (err) {
    return sendJson(res, err.statusCode || 401, { error: err.message });
  }

  if (req.method === 'GET') {
    const snap = await adminDb
      .collection('mcp_tokens')
      .where('ownerId', '==', owner.uid)
      .get();
    const tokens = [];
    for (const docSnap of snap.docs) {
      const d = docSnap.data();
      if (d.revoked) continue;
      tokens.push({
        id: docSnap.id,
        label: d.label || 'LLM-клиент',
        prefix: d.prefix || 'fc_****',
        createdAt: d.createdAt?.toDate?.()?.toISOString?.() || null,
        lastUsedAt: d.lastUsedAt?.toDate?.()?.toISOString?.() || null,
      });
    }
    tokens.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return sendJson(res, 200, { tokens });
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req, 16 * 1024);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message });
    }
    const label = String(body.label || 'Моя LLM').trim().slice(0, 100) || 'Моя LLM';
    const rawToken = `fc_${crypto.randomBytes(28).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const prefix = rawToken.slice(0, 10);

    await adminDb.collection('mcp_tokens').doc(tokenHash).set({
      ownerId: owner.uid,
      label,
      prefix,
      revoked: false,
      createdAt: FieldValue.serverTimestamp(),
    });

    return sendJson(res, 201, {
      id: tokenHash,
      label,
      prefix,
      token: rawToken,
    });
  }

  if (req.method === 'DELETE') {
    const tokenId = urlObj.searchParams.get('id') || '';
    if (!tokenId || !/^[a-f0-9]{64}$/.test(tokenId)) {
      return sendJson(res, 400, { error: 'Некорректный ID токена' });
    }
    const ref = adminDb.collection('mcp_tokens').doc(tokenId);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.ownerId !== owner.uid) {
      return sendJson(res, 404, { error: 'Токен не найден' });
    }
    await ref.update({ revoked: true });
    tokenCache.delete(tokenId);
    return sendJson(res, 200, { revoked: true, id: tokenId });
  }

  return sendJson(res, 405, { error: 'Method Not Allowed' });
}

async function handleApiMetrics(req, res) {
  let owner;
  try {
    owner = await verifyOwnerFirebaseToken(extractBearer(req));
  } catch (err) {
    return sendJson(res, err.statusCode || 401, { error: err.message });
  }

  const mem = process.memoryUsage();
  const sorted = [...metrics.latenciesMs].sort((a, b) => a - b);
  const avgMs = sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : 0;
  const p95Ms = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
  const client = activeClients.get(owner.uid);

  let wasmBytes = 0;
  let bundleBytes = 0;
  try {
    for (const f of fs.readdirSync(FIGCRAFT_DIR)) {
      if (f.endsWith('.wasm.bin')) wasmBytes = fs.statSync(path.join(FIGCRAFT_DIR, f)).size;
    }
    const bundlePath = path.join(PUBLIC_DIR, 'client.bundle.js');
    if (fs.existsSync(bundlePath)) bundleBytes = fs.statSync(bundlePath).size;
  } catch {
    // ignore
  }

  return sendJson(res, 200, {
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    canvasConnected: Boolean(client && client.ws.readyState === 1),
    canvasConnectedAt: client?.connectedAt || null,
    memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
    memoryHeapMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
    wsConnectionsTotal: metrics.wsConnectionsTotal,
    wsDisconnectsTotal: metrics.wsDisconnectsTotal,
    mcpRequestsTotal: metrics.mcpRequestsTotal,
    mcpToolCallsTotal: metrics.mcpToolCallsTotal,
    mcpToolErrorsTotal: metrics.mcpToolErrorsTotal,
    avgCommandLatencyMs: avgMs,
    p95CommandLatencyMs: p95Ms,
    assets: {
      wasmCompressedMb: Number((wasmBytes / (1024 * 1024)).toFixed(2)),
      clientBundleKb: Number((bundleBytes / 1024).toFixed(1)),
    },
  });
}

async function handleMcpRequest(req, res) {
  setCorsHeaders(res, req);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'DELETE') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET') {
    return sendJson(res, 405, {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Use POST /mcp for Streamable HTTP MCP requests.' },
      id: null,
    });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  const auth = await verifyMcpToken(extractBearer(req));
  if (!auth) {
    return sendJson(
      res,
      401,
      {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized: invalid or revoked Bearer MCP token.' },
        id: null,
      },
      { 'WWW-Authenticate': 'Bearer realm="figcraft-mcp"' }
    );
  }

  let body;
  try {
    body = await readJsonBody(req, 4 * 1024 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, {
      jsonrpc: '2.0',
      error: { code: -32700, message: err.message },
      id: null,
    });
  }

  metrics.mcpRequestsTotal += 1;

  // Support both single JSON-RPC request and batch arrays
  const isBatch = Array.isArray(body);
  const messages = isBatch ? body : [body];
  const responses = [];

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      responses.push({
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      });
      continue;
    }

    const isNotification = msg.id === undefined || msg.id === null;
    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      continue;
    }

    if (msg.method === 'initialize') {
      const requestedVersion = msg.params?.protocolVersion || '2025-03-26';
      responses.push({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'figcraft-cloud-mcp',
            version: '0.2.0',
          },
          instructions:
            'Удалённый MCP-сервер для управления открытым холстом FigCraft Web. Используйте create_rectangle, create_frame, create_text, set_properties, list_layers, undo, redo, delete_layers, get_screenshot и run_command.',
        },
      });
      continue;
    }

    if (msg.method === 'ping') {
      if (!isNotification) {
        responses.push({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
      continue;
    }

    if (msg.method === 'tools/list') {
      responses.push({
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: MCP_TOOLS },
      });
      continue;
    }

    if (msg.method === 'tools/call') {
      metrics.mcpToolCallsTotal += 1;
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      const callStart = Date.now();
      try {
        const result = await dispatchMcpTool(toolName, toolArgs, (rpcPayload) =>
          sendRpcToOwner(auth.ownerId, rpcPayload)
        );
        recordLatency(Date.now() - callStart);
        responses.push({
          jsonrpc: '2.0',
          id: msg.id,
          result,
        });
      } catch (err) {
        metrics.mcpToolErrorsTotal += 1;
        recordLatency(Date.now() - callStart);
        responses.push({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err.message || String(err) }],
          },
        });
      }
      continue;
    }

    if (!isNotification) {
      responses.push({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      });
    }
  }

  if (responses.length === 0) {
    res.writeHead(202);
    res.end();
    return;
  }

  return sendJson(res, 200, isBatch ? responses : responses[0], {
    'MCP-Protocol-Version': '2025-03-26',
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ok');
      return;
    }

    if (pathname === '/mcp') {
      await handleMcpRequest(req, res);
      return;
    }

    if (pathname === '/api/tokens') {
      await handleApiTokens(req, res, urlObj);
      return;
    }

    if (pathname === '/api/metrics') {
      await handleApiMetrics(req, res);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    // Serve license & notice files at root paths too
    if (pathname === '/LICENSE-APACHE' || pathname === '/LICENSE-MIT' || pathname === '/NOTICE') {
      return serveStaticFile(req, res, path.join(__dirname, pathname.slice(1)));
    }

    // Raw unmodified FigCraft entry point
    if (pathname === '/raw' || pathname === '/raw/') {
      res.writeHead(302, { Location: '/figcraft/index.html' });
      res.end();
      return;
    }

    // Serve official FigCraft static files under /figcraft/
    if (pathname === '/figcraft' || pathname === '/figcraft/') {
      return serveStaticFile(req, res, path.join(FIGCRAFT_DIR, 'index.html'));
    }
    if (pathname.startsWith('/figcraft/')) {
      const target = resolveSafe(FIGCRAFT_DIR, pathname.slice('/figcraft/'.length));
      return serveStaticFile(req, res, target);
    }

    // Serve shell files from public/
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const target = resolveSafe(PUBLIC_DIR, rel);
    return serveStaticFile(req, res, target);
  } catch (err) {
    console.error('Unhandled request error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }
});

// WebSocket server for authenticated FigCraft canvas tabs
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 * 1024 });

wss.on('connection', (ws) => {
  let authedOwnerId = null;
  let isAlive = true;

  const authTimeout = setTimeout(() => {
    if (!authedOwnerId) {
      ws.close(4001, 'Auth timeout');
    }
  }, 15_000);

  ws.on('pong', () => {
    isAlive = true;
    const entry = authedOwnerId ? activeClients.get(authedOwnerId) : null;
    if (entry && entry.ws === ws) {
      entry.lastPongAt = Date.now();
    }
  });

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'auth') {
      try {
        const decoded = await verifyOwnerFirebaseToken(msg.idToken);
        clearTimeout(authTimeout);
        authedOwnerId = decoded.uid;

        // Replace any older tab cleanly
        const existing = activeClients.get(authedOwnerId);
        if (existing && existing.ws !== ws && existing.ws.readyState === 1) {
          existing.ws.close(4002, 'Replaced by newer tab');
        }

        metrics.wsConnectionsTotal += 1;
        activeClients.set(authedOwnerId, {
          ws,
          connectedAt: new Date().toISOString(),
          lastPongAt: Date.now(),
          docName: String(msg.docName || 'Untitled').slice(0, 255),
        });

        ws.send(JSON.stringify({ type: 'auth_ok', uid: authedOwnerId, email: decoded.email }));
      } catch (err) {
        ws.send(JSON.stringify({ type: 'auth_error', error: err.message }));
        ws.close(4003, 'Unauthorized');
      }
      return;
    }

    if (!authedOwnerId) {
      ws.close(4001, 'Not authenticated');
      return;
    }

    if (msg.type === 'heartbeat') {
      isAlive = true;
      ws.send(JSON.stringify({ type: 'heartbeat_ack', ts: Date.now() }));
      return;
    }

    if (msg.type === 'rpc_result' && typeof msg.id === 'string') {
      const pending = pendingRpcs.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingRpcs.delete(msg.id);
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        pending.reject(new Error(msg.error || 'Команда FigCraft завершилась ошибкой'));
      }
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimeout);
    if (authedOwnerId) {
      metrics.wsDisconnectsTotal += 1;
      const entry = activeClients.get(authedOwnerId);
      if (entry && entry.ws === ws) {
        activeClients.delete(authedOwnerId);
      }
    }
  });

  ws._checkAlive = () => {
    if (!isAlive) {
      ws.terminate();
      return;
    }
    isAlive = false;
    try {
      ws.ping();
    } catch {
      ws.terminate();
    }
  };
});

// Keep WebSockets alive through Cloud Run and mobile NAT gateways
const heartbeatInterval = setInterval(() => {
  for (const ws of wss.clients) {
    if (typeof ws._checkAlive === 'function') {
      ws._checkAlive();
    }
  }
}, 25_000);
heartbeatInterval.unref();

server.listen(PORT, HOST, () => {
  console.log(`FigCraft Cloud server listening at http://localhost:${PORT}`);
});
