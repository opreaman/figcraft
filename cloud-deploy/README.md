# FigCraft Cloud Web + Remote MCP

Облачная обёртка для официальной веб-сборки **FigCraft** (`apps/figcraft-web`) с удалённым MCP-сервером (Streamable HTTP `/mcp`), WebSocket-мостом (`/ws`), авторизацией владельца через Google (Firebase Auth) и хранением проектов / недавних файлов (Firestore + локальный IndexedDB).

Лицензионные файлы `LICENSE-APACHE`, `LICENSE-MIT` и `NOTICE` сохранены без изменений.

## Архитектура

- `server.js` — HTTP/WebSocket-сервер для Google Cloud Run (`min=0, max=1`, таймаут 3600 с):
  - раздаёт веб-оболочку (`/`) и официальную веб-сборку FigCraft (`/figcraft/`, `/raw/`);
  - принимает удалённые MCP-команды по `POST /mcp` (проверка SHA-256 хэша Bearer-токена в Firestore `mcp_tokens`);
  - держит авторизованный WebSocket `/ws` с открытой вкладкой FigCraft (ping/pong каждые 25 с).
- `mcp-tools.js` — каталог и диспетчер MCP-инструментов (`create_rectangle`, `create_frame`, `create_text`, `set_properties`, `list_layers`, `undo`, `redo`, `delete_layers`, `get_screenshot`, `run_command`, `list_commands`).
- `src/client.js`, `public/index.html`, `public/styles.css` — мобильный интерфейс под iPhone / XeOS с автопереподключением WebSocket, управлением MCP-ключами и списком недавних проектов.
- `firestore.rules` & `firebase-blueprint.json` — строгие правила безопасности (доступ только владельцу).

## Повторная сборка и деплой

1. Скачать официальную веб-сборку FigCraft в `public/figcraft/`:
   ```bash
   gh release download v0.21.0 -R storytold/figcraft --pattern 'figcraft-web-*.zip'
   unzip figcraft-web-0.21.0.zip
   cp -R figcraft-web-0.21.0/. public/figcraft/
   ```
2. Собрать клиентский бандл и оставить только runtime-зависимости:
   ```bash
   npm install
   npm run build
   npm prune --omit=dev
   ```
3. Задеплоить на Cloud Run (`europe-west1`, `min=0`, `max=1`, `timeout=3600`):
   ```bash
   CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy figcraft-web \
     --project=emerald-sky-mmn89 --source . --no-build --base-image=nodejs22 \
     --run-upload --region=europe-west1 --allow-unauthenticated \
     --max=1 --no-cpu-boost --timeout=3600 \
     --labels=managed-by=antigravity --quiet
   ```
