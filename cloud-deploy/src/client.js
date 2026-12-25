import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  query,
  where,
  onSnapshot,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  serverTimestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

// Normalize 127.0.0.1 to localhost so Firebase Auth popup redirect matches authorized domains
const standaloneUrl = new URL(window.location.href);
if (standaloneUrl.hostname === '127.0.0.1') {
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId || null,
      providerInfo:
        u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Local IndexedDB store for instant full-size .figcraft backups (complements cloud projects list)
const LOCAL_DB_NAME = 'figcraft-cloud-local';
const LOCAL_STORE = 'files';

function openLocalDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LOCAL_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(LOCAL_STORE)) {
        req.result.createObjectStore(LOCAL_STORE, { keyPath: 'docKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putLocalFile(docKey, name, bytes) {
  const idb = await openLocalDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(LOCAL_STORE, 'readwrite');
    tx.objectStore(LOCAL_STORE).put({ docKey, name, bytes, updatedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getLocalFile(docKey) {
  const idb = await openLocalDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(LOCAL_STORE, 'readonly');
    const req = tx.objectStore(LOCAL_STORE).get(docKey);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function deleteLocalFile(docKey) {
  const idb = await openLocalDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(LOCAL_STORE, 'readwrite');
    tx.objectStore(LOCAL_STORE).delete(docKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function makeDocKey() {
  return 'doc_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// DOM Elements
const iframe = document.getElementById('figcraft-frame');
const btnProjects = document.getElementById('btn-projects');
const btnSave = document.getElementById('btn-save');
const btnMcp = document.getElementById('btn-mcp');
const btnAuth = document.getElementById('btn-auth');
const btnCollapse = document.getElementById('btn-collapse');
const btnExpand = document.getElementById('btn-expand');
const miniDot = document.getElementById('mini-dot');
const wsStatusText = document.getElementById('ws-status-text');
const docTitleEl = document.getElementById('doc-title');
const toastEl = document.getElementById('toast');
const backdrop = document.getElementById('drawer-backdrop');
const drawerProjects = document.getElementById('drawer-projects');
const drawerMcp = document.getElementById('drawer-mcp');
const projectNameInput = document.getElementById('project-name-input');
const btnSaveNow = document.getElementById('btn-save-now');
const btnNewProject = document.getElementById('btn-new-project');
const btnDownloadFile = document.getElementById('btn-download-file');
const btnToggleWebgl = document.getElementById('btn-toggle-webgl');
const recentListEl = document.getElementById('recent-list');
const recentCountEl = document.getElementById('recent-count');
const mcpCanvasStateEl = document.getElementById('mcp-canvas-state');
const mcpEndpointUrlEl = document.getElementById('mcp-endpoint-url');
const btnCopyMcpUrl = document.getElementById('btn-copy-mcp-url');
const btnReconnectWs = document.getElementById('btn-reconnect-ws');
const btnTestRect = document.getElementById('btn-test-rect');
const tokenLabelInput = document.getElementById('token-label-input');
const btnCreateToken = document.getElementById('btn-create-token');
const newTokenBox = document.getElementById('new-token-box');
const newTokenValueEl = document.getElementById('new-token-value');
const btnCopyToken = document.getElementById('btn-copy-token');
const btnCopyMcpJson = document.getElementById('btn-copy-mcp-json');
const tokensListEl = document.getElementById('tokens-list');
const authAlertEl = document.getElementById('auth-alert');

// App State
let currentUser = null;
let currentProjectId = null;
let currentDocKey = makeDocKey();
let currentDocName = 'Без названия';
let currentCreatedAt = null;
let recentProjects = [];
let unsubProjects = null;
let ws = null;
let wsReconnectTimer = null;
let wsHeartbeatTimer = null;
let wsReconnectAttempt = 0;
let lastGeneratedToken = '';
let webglForced = false;
let toastTimer = null;

const mcpEndpointUrl = `${window.location.origin}/mcp`;
mcpEndpointUrlEl.textContent = mcpEndpointUrl;
projectNameInput.value = currentDocName;

function showToast(message, durationMs = 2800) {
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), durationMs);
}

function setAuthAlert(html) {
  if (!html) {
    authAlertEl.classList.add('hidden');
    authAlertEl.innerHTML = '';
    return;
  }
  authAlertEl.innerHTML = html;
  authAlertEl.classList.remove('hidden');
}

function setWsUiState(state, label) {
  btnMcp.className = `status-pill status-${state}`;
  wsStatusText.textContent = label;
  miniDot.className = `dot dot-${state}`;
  mcpCanvasStateEl.textContent =
    state === 'online'
      ? 'Подключён к серверу (готов к командам LLM)'
      : state === 'connecting'
        ? 'Подключение…'
        : state === 'error'
          ? 'Ошибка авторизации или связи'
          : 'Не подключено (нужен вход)';
}

function openDrawer(el) {
  drawerProjects.classList.add('hidden');
  drawerMcp.classList.add('hidden');
  el.classList.remove('hidden');
  backdrop.classList.remove('hidden');
}

function closeDrawers() {
  drawerProjects.classList.add('hidden');
  drawerMcp.classList.add('hidden');
  backdrop.classList.add('hidden');
}

// Wait for window.figcraft inside the same-origin iframe
async function getFigCraftApi(timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const api = iframe.contentWindow?.figcraft;
      if (api && typeof api.execute === 'function') {
        return api;
      }
    } catch {
      // still loading
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Редактор FigCraft ещё загружается. Подождите пару секунд и повторите.');
}

async function executeRpcOnCanvas(msg) {
  const api = await getFigCraftApi();
  if (msg.kind === 'execute') {
    return await api.execute(msg.command, msg.params || {});
  }
  if (msg.kind === 'request') {
    return await api.request(msg.method, msg.params || {});
  }
  if (msg.kind === 'screenshot') {
    return await api.screenshot(msg.params || {});
  }
  if (msg.kind === 'commands') {
    return await api.commands();
  }
  throw new Error(`Неизвестный тип RPC: ${msg.kind}`);
}

// WebSocket Bridge with auto-reconnect & Cloud Run timeout resilience
function stopWebSocket() {
  clearTimeout(wsReconnectTimer);
  clearInterval(wsHeartbeatTimer);
  wsReconnectTimer = null;
  wsHeartbeatTimer = null;
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
}

async function connectWebSocket() {
  if (!currentUser) {
    setWsUiState('offline', 'Вход');
    return;
  }
  stopWebSocket();
  setWsUiState('connecting', 'Связь…');

  let idToken;
  try {
    idToken = await currentUser.getIdToken();
  } catch {
    setWsUiState('error', 'Ошибка');
    return;
  }

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${wsProto}//${window.location.host}/ws`);
  ws = socket;

  socket.onopen = () => {
    socket.send(
      JSON.stringify({
        type: 'auth',
        idToken,
        docName: currentDocName,
      })
    );
  };

  socket.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'auth_ok') {
      wsReconnectAttempt = 0;
      setAuthAlert('');
      setWsUiState('online', 'MCP');
      clearInterval(wsHeartbeatTimer);
      wsHeartbeatTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'heartbeat' }));
        }
      }, 25_000);
      return;
    }

    if (msg.type === 'auth_error') {
      setWsUiState('error', 'Нет доступа');
      setAuthAlert(msg.error || 'Доступ запрещён для этого аккаунта.');
      return;
    }

    if (msg.type === 'rpc' && msg.id) {
      try {
        const result = await executeRpcOnCanvas(msg);
        socket.send(JSON.stringify({ type: 'rpc_result', id: msg.id, ok: true, result }));
      } catch (err) {
        socket.send(
          JSON.stringify({
            type: 'rpc_result',
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }
  };

  socket.onclose = (ev) => {
    clearInterval(wsHeartbeatTimer);
    if (!currentUser) {
      setWsUiState('offline', 'Вход');
      return;
    }
    if (ev.code === 4003) {
      setWsUiState('error', 'Нет доступа');
      return;
    }
    setWsUiState('connecting', 'Переподкл…');
    const delayMs = Math.min(15_000, 1000 * Math.pow(2, wsReconnectAttempt));
    wsReconnectAttempt += 1;
    wsReconnectTimer = setTimeout(() => {
      if (currentUser) connectWebSocket();
    }, delayMs);
  };

  socket.onerror = () => {
    // onclose will trigger reconnect
  };
}

// Reconnect immediately when returning to XeOS / unlocking iPhone or regaining network
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentUser) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      wsReconnectAttempt = 0;
      connectWebSocket();
    }
  }
});

window.addEventListener('online', () => {
  if (currentUser && (!ws || ws.readyState !== WebSocket.OPEN)) {
    wsReconnectAttempt = 0;
    connectWebSocket();
  }
});

// Authentication (Firebase Google Sign-In)
async function triggerSignIn() {
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return null;
  }

  if (window.self !== window.top) {
    setAuthAlert(
      `Вход во встроенном окне может быть заблокирован. <a href="${standaloneUrl.toString()}" target="_blank" rel="noopener noreferrer">Открыть в браузере для входа</a>`
    );
  }

  try {
    const provider = new GoogleAuthProvider();
    const res = await signInWithPopup(auth, provider);
    setAuthAlert('');
    showToast(`Вы вошли как ${res.user.email}`);
    return res.user;
  } catch (err) {
    const code = err?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      setAuthAlert(
        `Окно входа было закрыто или заблокировано (${code}). <a href="${standaloneUrl.toString()}" target="_blank" rel="noopener noreferrer">Открыть в браузере для входа</a>`
      );
      openDrawer(drawerMcp);
    } else {
      showToast(`Ошибка входа: ${err?.message || code}`);
    }
    return null;
  }
}

async function apiFetch(url, options = {}) {
  if (!currentUser) throw new Error('Требуется вход в Google-аккаунт');
  const idToken = await currentUser.getIdToken();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// MCP Tokens UI
async function loadTokens() {
  if (!currentUser) {
    tokensListEl.innerHTML = '<div class="empty-state">Войдите через Google, чтобы управлять ключами.</div>';
    return;
  }
  try {
    const { tokens } = await apiFetch('/api/tokens');
    if (!tokens.length) {
      tokensListEl.innerHTML = '<div class="empty-state">Активных ключей пока нет. Создайте ключ выше.</div>';
      return;
    }
    tokensListEl.innerHTML = '';
    for (const t of tokens) {
      const item = document.createElement('div');
      item.className = 'list-item';
      const used = t.lastUsedAt
        ? `Использован: ${new Date(t.lastUsedAt).toLocaleString('ru-RU')}`
        : 'Ещё не использовался';
      item.innerHTML = `
        <div class="list-item-main">
          <div class="list-item-title"></div>
          <div class="list-item-meta"><code></code> · ${used}</div>
        </div>
        <button class="btn btn-danger" type="button">Отозвать</button>
      `;
      item.querySelector('.list-item-title').textContent = t.label;
      item.querySelector('code').textContent = `${t.prefix}…`;
      item.querySelector('button').addEventListener('click', async () => {
        if (!confirm(`Отозвать ключ «${t.label}»? LLM сразу потеряет доступ.`)) return;
        try {
          await apiFetch(`/api/tokens?id=${encodeURIComponent(t.id)}`, { method: 'DELETE' });
          showToast('Ключ отозван');
          loadTokens();
        } catch (err) {
          showToast(`Ошибка: ${err.message}`);
        }
      });
      tokensListEl.appendChild(item);
    }
  } catch (err) {
    tokensListEl.innerHTML = `<div class="empty-state">${err.message}</div>`;
  }
}

// Capture current .figcraft file bytes from the canvas via window.figcraft
async function captureCurrentDocumentBytes(targetName) {
  const api = await getFigCraftApi();
  const saved = await api.execute('file.saveAs', { data: true });
  const b64 = saved?.data;
  if (typeof b64 !== 'string' || !b64.length) {
    throw new Error('Не удалось получить файл от FigCraft. Попробуйте ещё раз.');
  }
  const bytes = base64ToUint8(b64);
  let layerCount = 0;
  try {
    const docInfo = await api.docInspect({ depth: 2, outline: true });
    layerCount = docInfo?.page?.children?.length || docInfo?.pages?.[0]?.children?.length || 0;
  } catch {
    // optional
  }
  return {
    bytes,
    fileName: targetName.endsWith('.figcraft') ? targetName : `${targetName}.figcraft`,
    layerCount,
  };
}

// Save Project to Local IndexedDB + Firestore Recent Files
async function saveCurrentProject() {
  if (!currentUser) {
    const signedIn = await triggerSignIn();
    if (!signedIn) return;
  }

  const cleanName = (projectNameInput.value || currentDocName || 'Без названия').trim().slice(0, 255);
  currentDocName = cleanName || 'Без названия';
  docTitleEl.textContent = currentDocName;

  showToast('Сохранение проекта…');
  try {
    const { bytes, layerCount } = await captureCurrentDocumentBytes(currentDocName);
    await putLocalFile(currentDocKey, currentDocName, bytes);

    const b64 = bytes.length <= 540_000 ? uint8ToBase64(bytes) : null;
    const isExisting = Boolean(currentProjectId);
    const projectId = currentProjectId || currentDocKey;
    const ref = doc(db, 'projects', projectId);

    try {
      if (isExisting) {
        const updatePayload = {
          name: currentDocName,
          sizeBytes: Math.trunc(bytes.length),
          layerCount: Math.trunc(layerCount),
          storageMode: b64 ? 'cloud' : 'local',
          dataBase64: b64 ? b64 : deleteField(),
          updatedAt: serverTimestamp(),
        };
        await updateDoc(ref, updatePayload);
      } else {
        const createPayload = {
          ownerId: currentUser.uid,
          name: currentDocName,
          docKey: currentDocKey,
          sizeBytes: Math.trunc(bytes.length),
          layerCount: Math.trunc(layerCount),
          storageMode: b64 ? 'cloud' : 'local',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (b64) {
          createPayload.dataBase64 = b64;
        }
        await setDoc(ref, createPayload);
        currentProjectId = projectId;
      }
      showToast(
        b64
          ? `Сохранено в облако (${Math.max(1, Math.round(bytes.length / 1024))} КБ)`
          : 'Сохранено локально в браузере (файл > 540 КБ)'
      );
    } catch (err) {
      handleFirestoreError(
        err,
        isExisting ? OperationType.UPDATE : OperationType.CREATE,
        `projects/${projectId}`
      );
    }
  } catch (err) {
    showToast(`Ошибка сохранения: ${err.message}`, 4000);
  }
}

async function openSavedProject(project) {
  showToast(`Открытие «${project.name}»…`);
  try {
    let bytes = null;
    if (project.dataBase64) {
      bytes = base64ToUint8(project.dataBase64);
      await putLocalFile(project.docKey, project.name, bytes);
    } else {
      const local = await getLocalFile(project.docKey);
      if (local?.bytes) {
        bytes = local.bytes instanceof Uint8Array ? local.bytes : new Uint8Array(local.bytes);
      }
    }

    if (!bytes) {
      showToast('Файл слишком большой для облака и был сохранён на другом устройстве.', 4500);
      return;
    }

    const api = await getFigCraftApi();
    const fname = project.name.endsWith('.figcraft') ? project.name : `${project.name}.figcraft`;
    await api.openFile(fname, bytes);

    currentProjectId = project.id;
    currentDocKey = project.docKey;
    currentDocName = project.name;
    currentCreatedAt = project.createdAt || null;
    docTitleEl.textContent = currentDocName;
    projectNameInput.value = currentDocName;
    closeDrawers();
    showToast(`Открыт проект «${project.name}»`);
  } catch (err) {
    showToast(`Не удалось открыть: ${err.message}`, 4000);
  }
}

function renderRecentProjects() {
  recentCountEl.textContent = String(recentProjects.length);
  if (!currentUser) {
    recentListEl.innerHTML =
      '<div class="empty-state">Войдите через Google, чтобы видеть сохранённые проекты.</div>';
    return;
  }
  if (!recentProjects.length) {
    recentListEl.innerHTML =
      '<div class="empty-state">Недавних файлов пока нет. Нажмите «Сохранить», чтобы сохранить текущий холст.</div>';
    return;
  }

  recentListEl.innerHTML = '';
  for (const p of recentProjects) {
    const item = document.createElement('div');
    item.className = 'list-item';
    const updated = p.updatedAt?.toDate ? p.updatedAt.toDate().toLocaleString('ru-RU') : 'Только что';
    const kb = Math.max(1, Math.round((p.sizeBytes || 0) / 1024));
    const where = p.storageMode === 'cloud' ? 'Облако' : 'Браузер';

    item.innerHTML = `
      <div class="list-item-main">
        <div class="list-item-title"></div>
        <div class="list-item-meta">${updated} · ${kb} КБ · ${where}</div>
      </div>
      <div class="row">
        <button class="btn btn-secondary btn-open" type="button">Открыть</button>
        <button class="btn btn-danger btn-del" type="button" title="Удалить">✕</button>
      </div>
    `;
    item.querySelector('.list-item-title').textContent = p.name;
    item.querySelector('.btn-open').addEventListener('click', () => openSavedProject(p));
    item.querySelector('.btn-del').addEventListener('click', async () => {
      if (!confirm(`Удалить проект «${p.name}»?`)) return;
      try {
        await deleteDoc(doc(db, 'projects', p.id));
        await deleteLocalFile(p.docKey).catch(() => {});
        if (currentProjectId === p.id) {
          currentProjectId = null;
          currentCreatedAt = null;
        }
        showToast('Проект удалён');
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `projects/${p.id}`);
      }
    });
    recentListEl.appendChild(item);
  }
}

// Auth state listener (gates all Firestore queries & WebSocket connection)
onAuthStateChanged(auth, (user) => {
  currentUser = user;
  if (unsubProjects) {
    unsubProjects();
    unsubProjects = null;
  }

  if (!user) {
    btnAuth.textContent = 'Войти';
    btnAuth.className = 'btn btn-primary';
    recentProjects = [];
    renderRecentProjects();
    loadTokens();
    stopWebSocket();
    setWsUiState('offline', 'Вход');
    return;
  }

  btnAuth.textContent = 'Выйти';
  btnAuth.className = 'btn btn-ghost';
  connectWebSocket();
  loadTokens();

  const q = query(collection(db, 'projects'), where('ownerId', '==', user.uid));
  unsubProjects = onSnapshot(
    q,
    (snap) => {
      recentProjects = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const ta = a.updatedAt?.toMillis?.() || 0;
          const tb = b.updatedAt?.toMillis?.() || 0;
          return tb - ta;
        });
      const current = recentProjects.find((p) => p.id === currentProjectId);
      if (current && current.createdAt) {
        currentCreatedAt = current.createdAt;
      }
      renderRecentProjects();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'projects');
      } catch {
        setAuthAlert('Доступ к проектам ограничен только для владельца аккаунта.');
      }
    }
  );
});

// UI Event Wiring
btnProjects.addEventListener('click', () => openDrawer(drawerProjects));
btnMcp.addEventListener('click', () => {
  openDrawer(drawerMcp);
  if (currentUser) loadTokens();
});
btnSave.addEventListener('click', saveCurrentProject);
btnSaveNow.addEventListener('click', saveCurrentProject);

btnAuth.addEventListener('click', async () => {
  if (currentUser) {
    await signOut(auth);
    showToast('Вы вышли из аккаунта');
  } else {
    await triggerSignIn();
  }
});

btnCollapse.addEventListener('click', () => {
  document.body.classList.add('bar-collapsed');
  btnExpand.classList.remove('hidden');
});

btnExpand.addEventListener('click', () => {
  document.body.classList.remove('bar-collapsed');
  btnExpand.classList.add('hidden');
});

backdrop.addEventListener('click', closeDrawers);
document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeDrawers));

btnNewProject.addEventListener('click', async () => {
  try {
    const api = await getFigCraftApi();
    await api.execute('file.new', {});
    currentProjectId = null;
    currentDocKey = makeDocKey();
    currentDocName = 'Без названия';
    currentCreatedAt = null;
    docTitleEl.textContent = currentDocName;
    projectNameInput.value = currentDocName;
    closeDrawers();
    showToast('Создан новый файл');
  } catch (err) {
    showToast(`Ошибка: ${err.message}`);
  }
});

btnDownloadFile.addEventListener('click', async () => {
  try {
    const { bytes, fileName } = await captureCurrentDocumentBytes(projectNameInput.value || currentDocName);
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`Скачивание ${fileName}`);
  } catch (err) {
    showToast(`Ошибка экспорта: ${err.message}`);
  }
});

btnToggleWebgl.addEventListener('click', () => {
  webglForced = !webglForced;
  iframe.src = webglForced ? '/figcraft/index.html?control&webgl' : '/figcraft/index.html?control';
  btnToggleWebgl.textContent = webglForced ? 'Режим WebGPU (авто)' : 'Режим WebGL2';
  showToast(webglForced ? 'Включён режим WebGL2' : 'Включён автовыбор WebGPU/WebGL2');
});

btnReconnectWs.addEventListener('click', () => {
  if (!currentUser) {
    triggerSignIn();
    return;
  }
  wsReconnectAttempt = 0;
  connectWebSocket();
  showToast('Переподключение WebSocket…');
});

btnCopyMcpUrl.addEventListener('click', async () => {
  await navigator.clipboard?.writeText(mcpEndpointUrl).catch(() => {});
  showToast('Адрес MCP скопирован');
});

btnTestRect.addEventListener('click', async () => {
  try {
    const api = await getFigCraftApi();
    const res = await api.execute('node.create', {
      type: 'rectangle',
      x: 80,
      y: 80,
      width: 220,
      height: 120,
      name: 'Тест MCP',
      props: { fill: '#3B82F6', cornerRadius: 12 },
    });
    showToast(`Прямоугольник создан (ID: ${res?.id ?? 'ok'})`);
    closeDrawers();
  } catch (err) {
    showToast(`Ошибка: ${err.message}`, 4000);
  }
});

btnCreateToken.addEventListener('click', async () => {
  if (!currentUser) {
    const signed = await triggerSignIn();
    if (!signed) return;
  }
  try {
    const label = tokenLabelInput.value.trim() || 'Моя LLM';
    const created = await apiFetch('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    lastGeneratedToken = created.token;
    newTokenValueEl.textContent = created.token;
    newTokenBox.classList.remove('hidden');
    tokenLabelInput.value = '';
    showToast('Новый MCP-ключ создан');
    loadTokens();
  } catch (err) {
    showToast(`Ошибка создания ключа: ${err.message}`, 4000);
  }
});

btnCopyToken.addEventListener('click', async () => {
  if (!lastGeneratedToken) return;
  await navigator.clipboard?.writeText(lastGeneratedToken).catch(() => {});
  showToast('Ключ скопирован');
});

btnCopyMcpJson.addEventListener('click', async () => {
  if (!lastGeneratedToken) return;
  const snippet = JSON.stringify(
    {
      mcpServers: {
        figcraft: {
          url: mcpEndpointUrl,
          headers: {
            Authorization: `Bearer ${lastGeneratedToken}`,
          },
        },
      },
    },
    null,
    2
  );
  await navigator.clipboard?.writeText(snippet).catch(() => {});
  showToast('JSON-конфиг скопирован');
});
