/**
 * LLM Client Service
 * 支持 OpenAI / DeepSeek / Anthropic / MiniMax 格式
 */

export type LLMProvider = 'openai' | 'anthropic' | 'deepseek' | 'minimax';

export interface LLMConfig {
  provider: LLMProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required: string[];
    };
  };
}

interface LLMResponse {
  content: string;
  toolCalls: ToolCall[];
}

const DEFAULT_CONFIGS: Record<LLMProvider, Omit<LLMConfig, 'apiKey'>> = {
  openai: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
  deepseek: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  anthropic: { provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
  minimax: { provider: 'minimax', baseUrl: 'https://api.minimax.chat/v1', model: 'abab6.5-chat' },
};

export class LLMClient {
  private config: LLMConfig;
  
  constructor(config: any) {
    const provider = config.provider as LLMProvider;
    const defaults = DEFAULT_CONFIGS[provider || 'openai'];
    this.config = { ...defaults, ...config } as LLMConfig;
  }
  
  async chat(messages: ChatMessage[], tools?: ToolDef[]): Promise<LLMResponse> {
    const { provider, apiKey, baseUrl, model } = this.config;
    
    if (provider === 'anthropic') {
      return this.callAnthropic(messages, tools);
    }
    
    // OpenAI 兼容格式（OpenAI / DeepSeek / MiniMax）
    const url = `${baseUrl}/chat/completions`;
    const body: any = { model, messages };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
    
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`LLM API error (${res.status}): ${err}`);
    }
    
    const data = await res.json();
    const choice = data.choices?.[0];
    
    return {
      content: choice?.message?.content || '',
      toolCalls: choice?.message?.tool_calls || [],
    };
  }
  
  async *chatStream(messages: ChatMessage[], tools?: ToolDef[]): AsyncGenerator<string> {
    const { provider, apiKey, baseUrl, model } = this.config;
    
    if (provider === 'anthropic') {
      yield* this.streamAnthropic(messages, tools);
      return;
    }
    
    const url = `${baseUrl}/chat/completions`;
    const body: any = { model, messages, stream: true };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
    
    if (!res.ok) {
      throw new Error(`LLM API error: ${res.status}`);
    }
    
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data: ')) continue;
        const data = trimmed.slice(6);
        if (data === '[DONE]') return;
        
        try {
          const json = JSON.parse(data);
          const delta = json.choices?.[0]?.delta;
          if (delta?.content) {
            yield delta.content;
          }
        } catch {}
      }
    }
  }
  
  private async callAnthropic(messages: ChatMessage[], tools?: ToolDef[]): Promise<LLMResponse> {
    const { apiKey, baseUrl, model } = this.config;
    
    // 分离 system message
    const systemMsg = messages.find(m => m.role === 'system');
    const nonSystemMsgs = messages.filter(m => m.role !== 'system');
    
    const body: any = {
      model,
      max_tokens: 4096,
      messages: nonSystemMsgs.map(m => ({
        role: m.role,
        content: m.content,
      })),
    };
    
    if (systemMsg) {
      body.system = systemMsg.content;
    }
    
    if (tools && tools.length > 0) {
      body.tools = tools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
      }));
    }
    
    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Anthropic API error (${res.status}): ${err}`);
    }
    
    const data = await res.json();
    const content = data.content || [];
    
    let textContent = '';
    const toolCalls: ToolCall[] = [];
    
    for (const block of content) {
      if (block.type === 'text') {
        textContent += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: {
            name: block.name,
            arguments: JSON.stringify(block.input),
          },
        });
      }
    }
    
    return { content: textContent, toolCalls };
  }
  
  private async *streamAnthropic(messages: ChatMessage[], tools?: ToolDef[]): AsyncGenerator<string> {
    const { apiKey, baseUrl, model } = this.config;
    
    const systemMsg = messages.find(m => m.role === 'system');
    const nonSystemMsgs = messages.filter(m => m.role !== 'system');
    
    const body: any = {
      model,
      max_tokens: 4096,
      stream: true,
      messages: nonSystemMsgs.map(m => ({ role: m.role, content: m.content })),
    };
    
    if (systemMsg) body.system = systemMsg.content;
    if (tools) {
      body.tools = tools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
      }));
    }
    
    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        try {
          const json = JSON.parse(trimmed.slice(6));
          if (json.type === 'content_block_delta' && json.delta?.text) {
            yield json.delta.text;
          }
        } catch {}
      }
    }
  }
}
