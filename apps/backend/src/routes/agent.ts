import { Router, Response } from 'express';
import { getDb } from '../services/database.js';
import { LLMClient, ChatMessage, ToolCall } from '../services/llm.js';
import { AuthRequest, authMiddleware } from '../middleware/auth.js';
import { agentRateLimit } from '../middleware/security.js';
import {
  loadAppRegistry,
  buildSystemPrompt,
  buildToolDefs,
  resolveAppAction,
  executeListApps,
} from '../services/appRegistry.js';

const router = Router();

// 启动时加载 App 注册表
loadAppRegistry();

// 所有 Agent 路由都需要认证
router.use(authMiddleware);

// Agent 聊天使用独立限流
router.use('/chat', agentRateLimit);

// ============ 工具函数 ============

/**
 * 获取用户的 LLM 配置
 */
function getUserLLMConfig(userId: number): { provider: string; apiKey: string; baseUrl?: string; model?: string } | null {
  const db = getDb();
  const config = db.prepare('SELECT * FROM llm_configs WHERE user_id = ?').get(userId) as any;

  if (!config) {
    if (process.env.OPENAI_API_KEY) return { provider: 'openai', apiKey: process.env.OPENAI_API_KEY };
    if (process.env.DEEPSEEK_API_KEY) return { provider: 'deepseek', apiKey: process.env.DEEPSEEK_API_KEY };
    if (process.env.ANTHROPIC_API_KEY) return { provider: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY };
    return null;
  }

  return {
    provider: config.provider,
    apiKey: config.api_key,
    baseUrl: config.base_url,
    model: config.model,
  };
}

/**
 * 获取聊天历史
 */
function getChatHistory(userId: number, limit: number = 50): ChatMessage[] {
  const db = getDb();
  const history = db.prepare(`
    SELECT role, content, tool_calls FROM chat_history
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(userId, limit) as any[];

  return history.reverse().map(h => ({
    role: h.role as any,
    content: h.content,
    tool_calls: h.tool_calls ? JSON.parse(h.tool_calls) : undefined,
  }));
}

/**
 * 保存消息到历史
 */
function saveMessage(userId: number, role: string, content: string, toolCalls?: any) {
  const db = getDb();
  db.prepare(`
    INSERT INTO chat_history (user_id, role, content, tool_calls)
    VALUES (?, ?, ?, ?)
  `).run(userId, role, content, toolCalls ? JSON.stringify(toolCalls) : null);
}

/**
 * 执行工具调用并返回结果
 */
async function executeToolCall(
  toolCall: ToolCall,
  userId: number,
): Promise<{ content: string; action?: { app_id: number; action_type: string; params: Record<string, string> } }> {
  const { name } = toolCall.function;
  let args: any;
  try {
    args = JSON.parse(toolCall.function.arguments);
  } catch {
    return { content: 'error: invalid JSON arguments' };
  }

  const db = getDb();

  switch (name) {
    case 'list_apps': {
      return { content: executeListApps() };
    }

    case 'app_action': {
      const { app_name, action_type, params: paramsStr } = args;
      if (!app_name || !action_type) {
        return { content: 'error: app_name and action_type are required' };
      }

      const resolved = resolveAppAction(app_name, action_type);
      if (typeof resolved === 'string') {
        return { content: resolved }; // error message
      }

      let params: Record<string, string> = {};
      if (paramsStr) {
        try {
          params = typeof paramsStr === 'string' ? JSON.parse(paramsStr) : paramsStr;
        } catch {
          return { content: 'error: params must be a valid JSON string' };
        }
      }

      return {
        content: `Action dispatched: ${app_name}.${action_type}(${JSON.stringify(params)})`,
        action: { app_id: resolved.appId, action_type: resolved.actionType, params },
      };
    }

    case 'nas_file_read': {
      const { path } = args;
      if (!path) return { content: 'error: path is required' };

      const lastSlash = path.lastIndexOf('/');
      const dirPath = lastSlash > 0 ? path.slice(0, lastSlash) : '/';
      const fileName = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;

      const file = db.prepare(`
        SELECT content, content_type, size FROM user_files
        WHERE user_id = ? AND file_path = ? AND file_name = ?
      `).get(userId, dirPath, fileName) as any;

      if (!file) return { content: `error: file not found: ${path}` };
      return { content: file.content || '' };
    }

    case 'nas_file_write': {
      const { path: dirPath, name: fileName, content } = args;
      if (!dirPath || !fileName) return { content: 'error: path and name are required' };

      const size = Buffer.byteLength(content || '', 'utf-8');
      db.prepare(`
        INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, file_path, file_name)
        DO UPDATE SET content = ?, content_type = ?, size = ?, updated_at = CURRENT_TIMESTAMP
      `).run(userId, dirPath, fileName, content, 'application/json', size,
             content, 'application/json', size);

      return { content: `File written: ${dirPath}/${fileName}` };
    }

    case 'nas_file_list': {
      const { path: listPath = '/' } = args;
      const files = db.prepare(`
        SELECT file_name, content_type, size, updated_at FROM user_files
        WHERE user_id = ? AND file_path = ?
        ORDER BY file_name
      `).all(userId, listPath) as any[];

      if (files.length === 0) return { content: `No files in ${listPath}` };
      const listing = files.map(f => `- ${f.file_name} (${f.content_type}, ${f.size}B)`).join('\n');
      return { content: `Files in ${listPath}:\n${listing}` };
    }

    case 'save_memory': {
      const { content: memContent, category } = args;
      if (!memContent) return { content: 'error: content is required' };

      // Save to user_files under /memory/
      const memoryId = `mem-${Date.now()}`;
      const memoryData = JSON.stringify({
        id: memoryId,
        content: memContent,
        category: category || 'other',
        createdAt: Date.now(),
      });

      const size = Buffer.byteLength(memoryData, 'utf-8');
      db.prepare(`
        INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id, file_path, file_name)
        DO UPDATE SET content = ?, content_type = ?, size = ?, updated_at = CURRENT_TIMESTAMP
      `).run(userId, '/memory', `${memoryId}.json`, memoryData, 'application/json', size,
             memoryData, 'application/json', size);

      return { content: `Memory saved: ${memContent}` };
    }

    default:
      return { content: `error: unknown tool "${name}"` };
  }
}

/**
 * 执行完整的 Tool Call 循环（支持多轮）
 * Agent 调用工具 → 获取结果 → 注入上下文 → Agent 继续推理
 * 最多循环 maxIterations 轮，防止无限循环
 */
async function executeToolCallLoop(
  client: LLMClient,
  messages: ChatMessage[],
  toolDefs: any[],
  userId: number,
  maxIterations: number = 5,
): Promise<{ content: string; actions: Array<{ app_id: number; action_type: string; params: Record<string, string> }> }> {
  const allActions: Array<{ app_id: number; action_type: string; params: Record<string, string> }> = [];
  let currentMessages = [...messages];
  let finalContent = '';

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const response = await client.chat(currentMessages, toolDefs);

    if (!response.toolCalls || response.toolCalls.length === 0) {
      // No more tool calls, we have the final response
      finalContent = response.content;
      break;
    }

    // Save the assistant message with tool_calls
    currentMessages.push({
      role: 'assistant',
      content: response.content || '',
      tool_calls: response.toolCalls,
    });

    // Execute each tool call and add results
    for (const tc of response.toolCalls) {
      const result = await executeToolCall(tc, userId);

      if (result.action) {
        allActions.push(result.action);
      }

      currentMessages.push({
        role: 'tool',
        content: result.content,
        tool_call_id: tc.id,
      });
    }

    finalContent = response.content || '';
  }

  return { content: finalContent, actions: allActions };
}

// ============ API Routes ============

/**
 * POST /api/agent/chat
 * 发送消息给 Agent（完整 tool call 循环）
 */
router.post('/chat', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { message, appContext } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }

    const llmConfig = getUserLLMConfig(userId);
    if (!llmConfig) {
      return res.status(400).json({ error: 'LLM not configured. Please set up your API key first.' });
    }

    // 保存用户消息
    saveMessage(userId, 'user', message);

    // 获取历史并构建消息
    const history = getChatHistory(userId);
    const toolDefs = buildToolDefs();
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      ...history,
    ];

    // 执行工具调用循环
    const client = new LLMClient(llmConfig);
    const result = await executeToolCallLoop(client, messages, toolDefs, userId);

    // 保存最终助手回复
    saveMessage(userId, 'assistant', result.content);

    res.json({
      reply: result.content,
      actions: result.actions,
    });
  } catch (err: any) {
    console.error('Agent chat error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

/**
 * POST /api/agent/chat/stream
 * 流式聊天（带 tool call 增量处理）
 */
router.post('/chat/stream', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { message } = req.body;

    const llmConfig = getUserLLMConfig(userId);
    if (!llmConfig) {
      return res.status(400).json({ error: 'LLM not configured' });
    }

    saveMessage(userId, 'user', message);

    const history = getChatHistory(userId);
    const toolDefs = buildToolDefs();
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      ...history,
    ];

    // SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const client = new LLMClient(llmConfig);

    // 对于流式模式，先做完整的 tool call 循环（非流式），
    // 然后将最终结果流式输出
    const result = await executeToolCallLoop(client, messages, toolDefs, userId);

    // 如果有 actions，先发送
    if (result.actions.length > 0) {
      res.write(`data: ${JSON.stringify({ type: 'actions', actions: result.actions })}\n\n`);
    }

    // 流式输出最终回复
    const content = result.content;
    const chunkSize = 10; // characters per chunk
    for (let i = 0; i < content.length; i += chunkSize) {
      const chunk = content.slice(i, i + chunkSize);
      res.write(`data: ${JSON.stringify({ type: 'delta', content: chunk })}\n\n`);
      // Small delay to simulate streaming
      await new Promise(r => setTimeout(r, 10));
    }

    saveMessage(userId, 'assistant', content);
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  } catch (err: any) {
    console.error('Stream error:', err);
    res.write(`data: ${JSON.stringify({ type: 'error', error: err.message })}\n\n`);
    res.end();
  }
});

/**
 * PUT /api/agent/config
 * 更新 LLM 配置
 */
router.put('/config', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { provider, apiKey, baseUrl, model } = req.body;

    if (!provider || !apiKey) {
      return res.status(400).json({ error: 'Provider and apiKey are required' });
    }

    const db = getDb();
    db.prepare(`
      INSERT INTO llm_configs (user_id, provider, api_key, base_url, model, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        provider = ?, api_key = ?, base_url = ?, model = ?, updated_at = CURRENT_TIMESTAMP
    `).run(userId, provider, apiKey, baseUrl || null, model || null,
           provider, apiKey, baseUrl || null, model || null);

    res.json({ success: true });
  } catch (err) {
    console.error('Config update error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/config
 * 获取当前 LLM 配置（不返回 API Key）
 */
router.get('/config', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const db = getDb();
    const config = db.prepare('SELECT provider, base_url, model FROM llm_configs WHERE user_id = ?').get(userId) as any;

    if (!config) {
      return res.json({ configured: false });
    }

    res.json({
      configured: true,
      provider: config.provider,
      baseUrl: config.base_url,
      model: config.model,
      hasApiKey: true,
    });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/history
 * 查询聊天历史（分页）
 */
router.get('/history', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const before = req.query.before as string; // timestamp cursor
    const db = getDb();

    let query = `
      SELECT id, role, content, tool_calls, created_at FROM chat_history
      WHERE user_id = ?
    `;
    const params: any[] = [userId];

    if (before) {
      query += ` AND created_at < ?`;
      params.push(before);
    }

    query += ` ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);

    const rows = db.prepare(query).all(...params) as any[];

    const messages = rows.reverse().map(r => ({
      id: r.id,
      role: r.role,
      content: r.content,
      toolCalls: r.tool_calls ? JSON.parse(r.tool_calls) : undefined,
      createdAt: r.created_at,
    }));

    res.json({
      messages,
      hasMore: rows.length === limit,
    });
  } catch (err) {
    console.error('History query error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/agent/history
 * 清除聊天历史
 */
router.delete('/history', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const db = getDb();
    db.prepare('DELETE FROM chat_history WHERE user_id = ?').run(userId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/actions
 * 获取所有可用的 App Action 定义（调试/前端用）
 */
router.get('/actions', async (req: AuthRequest, res: Response) => {
  try {
    const { getApps } = await import('../services/appRegistry.js');
    const apps = getApps();
    res.json({ apps });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
