/**
 * Remote MCP tool catalog and dispatcher for FigCraft Web (window.figcraft).
 * Maps high-level design tools directly onto FigCraft's verified control-protocol
 * and engine commands (docs/control-protocol.md & crates/mcp/src/tools.rs).
 */

export const MCP_TOOLS = [
  {
    name: 'create_rectangle',
    description:
      'Создать прямоугольник на открытом холсте FigCraft (engine: node.create, type=rectangle). Возвращает id и данные созданного слоя.',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Координата X (по умолчанию 0)' },
        y: { type: 'number', description: 'Координата Y (по умолчанию 0)' },
        width: { type: 'number', description: 'Ширина в пикселях (по умолчанию 200)' },
        height: { type: 'number', description: 'Высота в пикселях (по умолчанию 120)' },
        name: { type: 'string', description: 'Название слоя' },
        fill: { type: 'string', description: 'Цвет заливки в формате HEX, например "#3B82F6"' },
        stroke: { type: 'string', description: 'Цвет обводки в формате HEX' },
        strokeWeight: { type: 'number', description: 'Толщина обводки' },
        cornerRadius: { type: 'number', description: 'Скругление углов в пикселях' },
        opacity: { type: 'number', description: 'Прозрачность от 0 до 1' },
        parent: { type: ['number', 'string'], description: 'ID родительского фрейма (необязательно)' },
      },
      required: [],
    },
  },
  {
    name: 'create_frame',
    description:
      'Создать фрейм (артборд/контейнер) на открытом холсте FigCraft (engine: node.create, type=frame).',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Координата X (по умолчанию 0)' },
        y: { type: 'number', description: 'Координата Y (по умолчанию 0)' },
        width: { type: 'number', description: 'Ширина в пикселях (по умолчанию 390)' },
        height: { type: 'number', description: 'Высота в пикселях (по умолчанию 844)' },
        name: { type: 'string', description: 'Название фрейма' },
        fill: { type: 'string', description: 'Цвет фона в формате HEX, например "#FFFFFF"' },
        cornerRadius: { type: 'number', description: 'Скругление углов' },
        clip: { type: 'boolean', description: 'Обрезать содержимое по границам фрейма' },
        layout: {
          type: 'string',
          enum: ['horizontal', 'vertical', 'grid'],
          description: 'Режим автолейаута (необязательно)',
        },
        gap: { type: 'number', description: 'Отступ между элементами автолейаута' },
        padding: { type: 'number', description: 'Внутренний отступ фрейма' },
        parent: { type: ['number', 'string'], description: 'ID родительского фрейма (необязательно)' },
      },
      required: [],
    },
  },
  {
    name: 'create_text',
    description:
      'Создать текстовый слой на открытом холсте FigCraft (engine: node.create, type=text).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Текст слоя' },
        x: { type: 'number', description: 'Координата X (по умолчанию 0)' },
        y: { type: 'number', description: 'Координата Y (по умолчанию 0)' },
        width: { type: 'number', description: 'Ширина блока для переноса строк (необязательно)' },
        name: { type: 'string', description: 'Название слоя' },
        fontSize: { type: 'number', description: 'Размер шрифта (например 24)' },
        fontFamily: { type: 'string', description: 'Шрифт (например "Inter")' },
        fontStyle: { type: 'string', description: 'Начертание (например "Regular", "Bold")' },
        fill: { type: 'string', description: 'Цвет текста в формате HEX, например "#111827"' },
        parent: { type: ['number', 'string'], description: 'ID родительского фрейма (необязательно)' },
      },
      required: ['text'],
    },
  },
  {
    name: 'set_properties',
    description:
      'Изменить свойства одного или нескольких слоёв за один шаг истории (engine: node.set). Поддерживает x, y, width, height, name, fill, fills, stroke, strokeWeight, cornerRadius, opacity, rotation, visible, locked, characters, fontSize, fontFamily, fontStyle, layout, gap, padding и др.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: ['number', 'string'] },
          description: 'Список ID слоёв (если не указан — применяет к текущему выделению)',
        },
        props: {
          type: 'object',
          description: 'Объект со свойствами для изменения',
        },
      },
      required: ['props'],
    },
  },
  {
    name: 'list_layers',
    description:
      'Получить дерево слоёв и состояние текущего документа (control: document.inspect).',
    inputSchema: {
      type: 'object',
      properties: {
        depth: { type: 'number', description: 'Глубина дерева слоёв (по умолчанию 4)' },
        allPages: { type: 'boolean', description: 'Показать все страницы (по умолчанию false)' },
        outline: { type: 'boolean', description: 'Компактный режим только с id, name, type, bounds' },
      },
      required: [],
    },
  },
  {
    name: 'undo',
    description: 'Отменить последнее действие на холсте (engine: edit.undo).',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'redo',
    description: 'Повторить отменённое действие на холсте (engine: edit.redo).',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'delete_layers',
    description: 'Удалить указанные слои по их ID (engine: edit.delete).',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: ['number', 'string'] },
          description: 'Список ID слоёв для удаления',
        },
      },
      required: ['ids'],
    },
  },
  {
    name: 'get_screenshot',
    description: 'Сделать скриншот текущего холста FigCraft в формате PNG.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'run_command',
    description:
      'Выполнить произвольную команду движка FigCraft (engine.execute). Используйте list_commands чтобы увидеть доступные команды.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Имя команды движка, например "node.create"' },
        params: { type: 'object', description: 'Параметры команды' },
      },
      required: ['command'],
    },
  },
  {
    name: 'list_commands',
    description: 'Получить список доступных команд движка FigCraft (engine.commands).',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Необязательный фильтр по подстроке имени команды' },
      },
      required: [],
    },
  },
];

function coerceId(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v.trim());
  return v;
}

function buildProps(args, keys) {
  const props = {};
  for (const key of keys) {
    if (args[key] !== undefined && args[key] !== null) {
      props[key] = args[key];
    }
  }
  return Object.keys(props).length > 0 ? props : undefined;
}

/**
 * Execute an MCP tool against a live browser tab via `sendRpc(payload)`.
 */
export async function dispatchMcpTool(toolName, rawArgs, sendRpc) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (toolName) {
    case 'create_rectangle': {
      const props = buildProps(args, ['fill', 'stroke', 'strokeWeight', 'cornerRadius', 'opacity']);
      const params = {
        type: 'rectangle',
        x: typeof args.x === 'number' ? args.x : 0,
        y: typeof args.y === 'number' ? args.y : 0,
        width: typeof args.width === 'number' ? args.width : 200,
        height: typeof args.height === 'number' ? args.height : 120,
      };
      if (typeof args.name === 'string' && args.name.trim()) params.name = args.name.trim();
      if (args.parent !== undefined && args.parent !== null) params.parent = coerceId(args.parent);
      if (props) params.props = props;

      const created = await sendRpc({ kind: 'execute', command: 'node.create', params });
      let node = null;
      if (created && created.id !== undefined) {
        try {
          node = await sendRpc({ kind: 'request', method: 'node.get', params: { id: created.id, depth: 0 } });
        } catch {
          // Best-effort node readout
        }
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ id: created?.id, node, raw: created }, null, 2) }],
      };
    }

    case 'create_frame': {
      const props = buildProps(args, ['fill', 'cornerRadius', 'clip', 'layout', 'gap', 'padding']);
      const params = {
        type: 'frame',
        x: typeof args.x === 'number' ? args.x : 0,
        y: typeof args.y === 'number' ? args.y : 0,
        width: typeof args.width === 'number' ? args.width : 390,
        height: typeof args.height === 'number' ? args.height : 844,
      };
      if (typeof args.name === 'string' && args.name.trim()) params.name = args.name.trim();
      if (args.parent !== undefined && args.parent !== null) params.parent = coerceId(args.parent);
      if (props) params.props = props;

      const created = await sendRpc({ kind: 'execute', command: 'node.create', params });
      let node = null;
      if (created && created.id !== undefined) {
        try {
          node = await sendRpc({ kind: 'request', method: 'node.get', params: { id: created.id, depth: 0 } });
        } catch {
          // Best-effort
        }
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ id: created?.id, node, raw: created }, null, 2) }],
      };
    }

    case 'create_text': {
      if (typeof args.text !== 'string' || !args.text.length) {
        throw new Error('Параметр `text` обязателен и должен быть непустой строкой.');
      }
      const props = buildProps(args, ['fontSize', 'fontFamily', 'fontStyle', 'fill']);
      const params = {
        type: 'text',
        text: args.text,
        x: typeof args.x === 'number' ? args.x : 0,
        y: typeof args.y === 'number' ? args.y : 0,
      };
      if (typeof args.width === 'number') params.width = args.width;
      if (typeof args.name === 'string' && args.name.trim()) params.name = args.name.trim();
      if (args.parent !== undefined && args.parent !== null) params.parent = coerceId(args.parent);
      if (props) params.props = props;

      const created = await sendRpc({ kind: 'execute', command: 'node.create', params });
      let node = null;
      if (created && created.id !== undefined) {
        try {
          node = await sendRpc({ kind: 'request', method: 'node.get', params: { id: created.id, depth: 0 } });
        } catch {
          // Best-effort
        }
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ id: created?.id, node, raw: created }, null, 2) }],
      };
    }

    case 'set_properties': {
      if (!args.props || typeof args.props !== 'object' || Array.isArray(args.props) || Object.keys(args.props).length === 0) {
        throw new Error('Параметр `props` должен быть непустым объектом.');
      }
      const params = { props: args.props };
      if (Array.isArray(args.ids) && args.ids.length > 0) {
        params.ids = args.ids.map(coerceId);
      }
      const res = await sendRpc({ kind: 'execute', command: 'node.set', params });
      return {
        content: [{ type: 'text', text: JSON.stringify(res ?? { ok: true }, null, 2) }],
      };
    }

    case 'list_layers': {
      const params = {
        depth: typeof args.depth === 'number' ? Math.max(0, Math.min(16, Math.floor(args.depth))) : 4,
      };
      if (typeof args.allPages === 'boolean') params.allPages = args.allPages;
      if (typeof args.outline === 'boolean') params.outline = args.outline;
      const doc = await sendRpc({ kind: 'request', method: 'document.inspect', params });
      return {
        content: [{ type: 'text', text: JSON.stringify(doc, null, 2) }],
      };
    }

    case 'undo': {
      const res = await sendRpc({ kind: 'execute', command: 'edit.undo', params: { scope: 'file' } });
      return {
        content: [{ type: 'text', text: JSON.stringify(res ?? { undone: true }, null, 2) }],
      };
    }

    case 'redo': {
      const res = await sendRpc({ kind: 'execute', command: 'edit.redo', params: { scope: 'file' } });
      return {
        content: [{ type: 'text', text: JSON.stringify(res ?? { redone: true }, null, 2) }],
      };
    }

    case 'delete_layers': {
      if (!Array.isArray(args.ids) || args.ids.length === 0) {
        throw new Error('Параметр `ids` должен быть непустым массивом ID слоёв.');
      }
      const res = await sendRpc({
        kind: 'execute',
        command: 'edit.delete',
        params: { ids: args.ids.map(coerceId) },
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(res ?? { deleted: args.ids }, null, 2) }],
      };
    }

    case 'get_screenshot': {
      const scale = typeof args.scale === 'number' && args.scale > 0 && args.scale <= 4 ? args.scale : 1;
      const shot = await sendRpc({ kind: 'request', method: 'ui.render', params: { scale } });
      const data = shot?.data || shot?.png || null;
      if (typeof data === 'string' && data.length > 0) {
        return {
          content: [{ type: 'image', data, mimeType: 'image/png' }],
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(shot, null, 2) }],
      };
    }

    case 'run_command': {
      if (typeof args.command !== 'string' || !args.command.trim()) {
        throw new Error('Параметр `command` обязателен.');
      }
      const res = await sendRpc({
        kind: 'execute',
        command: args.command.trim(),
        params: args.params && typeof args.params === 'object' ? args.params : {},
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(res ?? { ok: true }, null, 2) }],
      };
    }

    case 'list_commands': {
      const list = await sendRpc({ kind: 'commands', params: {} });
      let filtered = list;
      if (typeof args.filter === 'string' && args.filter.trim() && Array.isArray(list)) {
        const needle = args.filter.trim().toLowerCase();
        filtered = list.filter((item) => JSON.stringify(item).toLowerCase().includes(needle));
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(filtered, null, 2) }],
      };
    }

    default:
      throw new Error(`Неизвестный инструмент: ${toolName}`);
  }
}
