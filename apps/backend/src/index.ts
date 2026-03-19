import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import authRoutes from './routes/auth.js';
import fileRoutes from './routes/files.js';
import agentRoutes from './routes/agent.js';
import appRoutes from './routes/apps.js';
import userRoutes from './routes/user.js';
import { closeDb, getDb } from './services/database.js';
import { LLMClient, ChatMessage, ToolCall } from './services/llm.js';
import { loadAppRegistry, buildSystemPrompt, buildToolDefs, resolveAppAction, executeListApps } from './services/appRegistry.js';
import { addClient, removeClient, getClientCount } from './services/wsManager.js';
import { apiRateLimit, strictRateLimit, securityHeaders, requestLogger, validateJsonBody, validatePath } from './middleware/security.js';
import jwt from 'jsonwebtoken';

const app = express();
const PORT = parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '0.0.0.0';
const JWT_SECRET = process.env.JWT_SECRET || 'openroom-dev-secret';

// 安全检查：生产环境必须设置强 JWT_SECRET
if (JWT_SECRET === 'openroom-dev-secret' && process.env.NODE_ENV === 'production') {
  console.error('❌ FATAL: JWT_SECRET must be changed in production!');
  process.exit(1);
}

// 启动时加载 App 注册表
loadAppRegistry();

// 中间件
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(securityHeaders);
app.use(requestLogger);
app.use(validateJsonBody());
app.use(validatePath);
app.use(apiRateLimit);

// 路由
app.use('/api/auth', authRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/apps', appRoutes);
app.use('/api/user', userRoutes);

// 健康检查
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    wsConnections: getClientCount(),
  });
});

// 创建 HTTP 服务器
const server = createServer(app);

// WebSocket 服务器
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '', `http://${req.headers.host}`);
  const token = url.searchParams.get('token');

  if (!token) {
    ws.close(4001, 'Missing authentication token');
    return;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    const userId = decoded.userId;

    addClient(ws, userId);
    console.log(`[WS] Client connected: user=${userId}, total=${getClientCount()}`);

    ws.on('message', async (data) => {
      try {
        const msg = JSON.parse(data.toString());

        switch (msg.type) {
          case 'message':
            await handleAgentMessage(ws, userId, msg.content, msg.appContext);
            break;
          case 'ping':
            ws.send(JSON.stringify({ type: 'pong' }));
            break;
          default:
            console.log(`[WS] Unknown message type: ${msg.type}`);
        }
      } catch (err) {
        console.error('[WS] Message handling error:', err);
        ws.send(JSON.stringify({ type: 'error', error: 'Invalid message format' }));
      }
    });

    ws.on('close', () => {
      removeClient(ws);
      console.log(`[WS] Client disconnected: user=${userId}, total=${getClientCount()}`);
    });

    ws.on('error', (err) => {
      console.error('[WS] Error:', err);
      removeClient(ws);
    });

    ws.send(JSON.stringify({ type: 'connected', userId }));
  } catch (err) {
    ws.close(4002, 'Invalid token');
  }
});

// ============ Tool Call 执行 ============

function executeWsToolCall(toolCall: ToolCall, userId: number): { content: string; action?: any } {
  const { name } = toolCall.function;
  let args: any;
  try { args = JSON.parse(toolCall.function.arguments); } catch { return { content: 'error: invalid JSON' }; }

  const db = getDb();

  switch (name) {
    case 'list_apps':
      return { content: executeListApps() };

    case 'app_action': {
      const { app_name, action_type, params: paramsStr } = args;
      if (!app_name || !action_type) return { content: 'error: app_name and action_type required' };
      const resolved = resolveAppAction(app_name, action_type);
      if (typeof resolved === 'string') return { content: resolved };
      let params: Record<string, string> = {};
      if (paramsStr) { try { params = typeof paramsStr === 'string' ? JSON.parse(paramsStr) : paramsStr; } catch { return { content: 'error: bad params' }; } }
      return { content: `Action dispatched: ${app_name}.${action_type}`, action: { app_id: resolved.appId, action_type: resolved.actionType, params } };
    }

    case 'nas_file_read': {
      const { path } = args; if (!path) return { content: 'error: path required' };
      const ls = path.lastIndexOf('/');
      const dir = ls > 0 ? path.slice(0, ls) : '/';
      const fn = ls >= 0 ? path.slice(ls + 1) : path;
      const file = db.prepare('SELECT content FROM user_files WHERE user_id = ? AND file_path = ? AND file_name = ?').get(userId, dir, fn) as any;
      return file ? { content: file.content || '' } : { content: `error: not found: ${path}` };
    }

    case 'nas_file_write': {
      const { path: dir, name: fn, content } = args;
      if (!dir || !fn) return { content: 'error: path and name required' };
      const size = Buffer.byteLength(content || '', 'utf-8');
      db.prepare(`INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, file_path, file_name) DO UPDATE SET content=?, content_type=?, size=?, updated_at=CURRENT_TIMESTAMP`
      ).run(userId, dir, fn, content, 'application/json', size, content, 'application/json', size);
      return { content: `Written: ${dir}/${fn}` };
    }

    case 'nas_file_list': {
      const { path: lp = '/' } = args;
      const files = db.prepare('SELECT file_name, size FROM user_files WHERE user_id = ? AND file_path = ?').all(userId, lp) as any[];
      return { content: files.length ? files.map(f => `- ${f.file_name} (${f.size}B)`).join('\n') : `Empty: ${lp}` };
    }

    case 'save_memory': {
      const { content: mc, category } = args; if (!mc) return { content: 'error: content required' };
      const mid = `mem-${Date.now()}`;
      const md = JSON.stringify({ id: mid, content: mc, category: category || 'other', createdAt: Date.now() });
      const sz = Buffer.byteLength(md, 'utf-8');
      db.prepare(`INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, file_path, file_name) DO UPDATE SET content=?, content_type=?, size=?, updated_at=CURRENT_TIMESTAMP`
      ).run(userId, '/memory', `${mid}.json`, md, 'application/json', sz, md, 'application/json', sz);
      return { content: `Memory saved: ${mc}` };
    }

    default:
      return { content: `error: unknown tool "${name}"` };
  }
}

// ============ WS Agent Handler ============

async function handleAgentMessage(ws: WebSocket, userId: number, content: string, appContext?: any) {
  const db = getDb();
  const config = db.prepare('SELECT * FROM llm_configs WHERE user_id = ?').get(userId) as any;

  if (!config) {
    const apiKey = process.env.OPENAI_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      ws.send(JSON.stringify({ type: 'error', error: 'LLM not configured' }));
      return;
    }
  }

  const llmConfig = config ? {
    provider: config.provider, apiKey: config.api_key, baseUrl: config.base_url, model: config.model,
  } : {
    provider: process.env.OPENAI_API_KEY ? 'openai' : 'deepseek',
    apiKey: process.env.OPENAI_API_KEY || process.env.DEEPSEEK_API_KEY!,
  };

  db.prepare('INSERT INTO chat_history (user_id, role, content) VALUES (?, ?, ?)').run(userId, 'user', content);

  const history = db.prepare(`
    SELECT role, content, tool_calls FROM chat_history
    WHERE user_id = ? ORDER BY created_at DESC LIMIT 50
  `).all(userId) as any[];

  const toolDefs = buildToolDefs();
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    ...history.reverse().map(h => ({
      role: h.role as any, content: h.content,
      tool_calls: h.tool_calls ? JSON.parse(h.tool_calls) : undefined,
    })),
  ];

  try {
    const client = new LLMClient(llmConfig);
    const allActions: any[] = [];
    let currentMessages = [...messages];
    let finalContent = '';

    for (let iteration = 0; iteration < 5; iteration++) {
      const response = await client.chat(currentMessages, toolDefs);

      if (!response.toolCalls || response.toolCalls.length === 0) {
        finalContent = response.content;
        break;
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'tool_calls', tools: response.toolCalls.map(tc => tc.function.name) }));
      }

      currentMessages.push({ role: 'assistant', content: response.content || '', tool_calls: response.toolCalls });

      for (const tc of response.toolCalls) {
        const result = executeWsToolCall(tc, userId);
        if (result.action) {
          allActions.push(result.action);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'action', action: result.action }));
          }
        }
        currentMessages.push({ role: 'tool', content: result.content, tool_call_id: tc.id });
      }

      finalContent = response.content || '';
    }

    if (finalContent && ws.readyState === WebSocket.OPEN) {
      const chunkSize = 15;
      for (let i = 0; i < finalContent.length; i += chunkSize) {
        ws.send(JSON.stringify({ type: 'delta', content: finalContent.slice(i, i + chunkSize) }));
        await new Promise(r => setTimeout(r, 8));
      }
    }

    db.prepare('INSERT INTO chat_history (user_id, role, content) VALUES (?, ?, ?)').run(userId, 'assistant', finalContent);

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'done', actions: allActions }));
    }
  } catch (err: any) {
    console.error('[WS] LLM error:', err);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'error', error: err.message }));
    }
  }
}

// ============ 启动 ============

server.listen(PORT, HOST, () => {
  console.log(`
🚀 OpenRoom Backend Server started!

   HTTP: http://${HOST}:${PORT}
   WebSocket: ws://${HOST}:${PORT}/ws

   API Endpoints:
   - POST /api/auth/register
   - POST /api/auth/login
   - GET  /api/user/profile
   - GET  /api/files
   - GET  /api/files/tree
   - POST /api/files/move
   - POST /api/files/copy
   - POST /api/agent/chat
   - GET  /api/agent/history
   - GET  /api/apps
   - GET  /api/apps/:appId/data
   - WS   /ws?token=<jwt>
  `);
});

process.on('SIGTERM', () => { console.log('Shutting down...'); server.close(); closeDb(); process.exit(0); });
process.on('SIGINT', () => { console.log('Shutting down...'); server.close(); closeDb(); process.exit(0); });
