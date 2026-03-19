/**
 * OpenRoom Backend API Client
 * 统一管理与后端的所有通信
 */

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3001';
const WS_BASE = import.meta.env.VITE_WS_BASE || 'ws://localhost:3001';

// ============ Token 管理 ============

let authToken: string | null = localStorage.getItem('openroom_token');

export function setToken(token: string) {
  authToken = token;
  localStorage.setItem('openroom_token', token);
}

export function getToken(): string | null {
  return authToken;
}

export function clearToken() {
  authToken = null;
  localStorage.removeItem('openroom_token');
}

export function isAuthenticated(): boolean {
  return !!authToken;
}

// ============ HTTP 请求封装 ============

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...options.headers,
  };
  
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  
  if (res.status === 401) {
    clearToken();
    throw new Error('Unauthorized');
  }
  
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `Request failed: ${res.status}`);
  }
  
  return res.json();
}

// ============ Auth API ============

export interface User {
  id: number;
  username: string;
  nickname: string;
  avatar_url?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export async function register(username: string, password: string, nickname?: string): Promise<AuthResponse> {
  const res = await request<AuthResponse>('/api/auth/register', {
    method: 'POST',
    body: { username, password, nickname },
  });
  setToken(res.token);
  return res;
}

export async function login(username: string, password: string): Promise<AuthResponse> {
  const res = await request<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  setToken(res.token);
  return res;
}

export async function logout() {
  clearToken();
}

export async function refreshToken(): Promise<string> {
  const res = await request<{ token: string }>('/api/auth/refresh', { method: 'POST' });
  setToken(res.token);
  return res.token;
}

// ============ Files API ============

export interface FileInfo {
  file_path: string;
  file_name: string;
  content_type: string;
  size: number;
  created_at: string;
  updated_at: string;
}

export async function listFiles(path: string = '/'): Promise<{ files: FileInfo[]; path: string }> {
  return request(`/api/files?path=${encodeURIComponent(path)}`);
}

export async function getFile(filePath: string): Promise<{ path: string; content: string; content_type: string }> {
  return request(`/api/files/content?path=${encodeURIComponent(filePath)}`);
}

export async function putFile(path: string, name: string, content: string, contentType?: string) {
  return request('/api/files', {
    method: 'PUT',
    body: { path, name, content, content_type: contentType },
  });
}

export async function putFilesBatch(files: Array<{ path: string; name: string; content: string; content_type?: string }>) {
  return request('/api/files/batch', {
    method: 'PUT',
    body: { files },
  });
}

export async function deleteFiles(paths: string[]) {
  return request('/api/files', {
    method: 'DELETE',
    body: { paths },
  });
}

export async function searchFiles(query: string): Promise<{ files: FileInfo[]; query: string }> {
  return request(`/api/files/search?q=${encodeURIComponent(query)}`);
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  contentType?: string;
  updatedAt?: string;
  children?: FileTreeNode[];
}

export async function getFileTree(path: string = '/', maxDepth: number = 3): Promise<{ tree: FileTreeNode }> {
  return request(`/api/files/tree?path=${encodeURIComponent(path)}&maxDepth=${maxDepth}`);
}

export async function moveFile(fromPath: string, toPath: string) {
  return request('/api/files/move', {
    method: 'POST',
    body: { fromPath, toPath },
  });
}

export async function copyFile(fromPath: string, toPath: string) {
  return request('/api/files/copy', {
    method: 'POST',
    body: { fromPath, toPath },
  });
}

// ============ Agent API ============

export interface AgentResponse {
  reply: string;
  actions?: Array<{
    app_id: number;
    action_type: string;
    params: Record<string, string>;
  }>;
}

export async function sendAgentMessage(message: string, appContext?: unknown): Promise<AgentResponse> {
  return request('/api/agent/chat', {
    method: 'POST',
    body: { message, appContext },
  });
}

export async function updateLLMConfig(config: { provider: string; apiKey: string; baseUrl?: string; model?: string }) {
  return request('/api/agent/config', {
    method: 'PUT',
    body: config,
  });
}

export async function getLLMConfig() {
  return request<{ configured: boolean; provider?: string; baseUrl?: string; model?: string; hasApiKey?: boolean }>('/api/agent/config');
}

export async function clearChatHistory() {
  return request('/api/agent/history', { method: 'DELETE' });
}

export async function getChatHistory(options?: { limit?: number; before?: string }): Promise<{
  messages: Array<{ id: number; role: string; content: string; toolCalls?: any[]; createdAt: string }>;
  hasMore: boolean;
}> {
  const params = new URLSearchParams();
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.before) params.set('before', options.before);
  return request(`/api/agent/history?${params.toString()}`);
}

export async function getAgentActions() {
  return request<{ apps: any[] }>('/api/agent/actions');
}

// ============ Apps API ============

export interface AppInfo {
  appId: number;
  appName: string;
  displayName: string;
  route: string;
  hasData: boolean;
  updatedAt: string | null;
}

export async function listApps(): Promise<{ apps: AppInfo[] }> {
  return request('/api/apps');
}

export async function getAppData(appId: number): Promise<{ appId: number; data: any; exists: boolean }> {
  return request(`/api/apps/${appId}/data`);
}

export async function putAppData(appId: number, data: any) {
  return request(`/api/apps/${appId}/data`, {
    method: 'PUT',
    body: { data },
  });
}

export async function deleteAppData(appId: number) {
  return request(`/api/apps/${appId}/data`, { method: 'DELETE' });
}

export async function patchAppData(appId: number, patch: Record<string, any>) {
  return request(`/api/apps/${appId}/data/patch`, {
    method: 'POST',
    body: { patch },
  });
}

// ============ User API ============

export interface UserProfile {
  id: number;
  username: string;
  nickname: string;
  avatarUrl?: string;
  settings: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export async function getUserProfile(): Promise<UserProfile> {
  return request('/api/user/profile');
}

export async function updateUserProfile(data: { nickname?: string; avatarUrl?: string }) {
  return request('/api/user/profile', {
    method: 'PUT',
    body: data,
  });
}

export async function getUserSettings(): Promise<{ settings: Record<string, any> }> {
  return request('/api/user/settings');
}

export async function updateUserSettings(settings: Record<string, any>) {
  return request('/api/user/settings', {
    method: 'PUT',
    body: { settings },
  });
}

export async function patchUserSettings(patch: Record<string, any>) {
  return request('/api/user/settings/patch', {
    method: 'POST',
    body: { patch },
  });
}

// ============ WebSocket 客户端 ============

export type WSMessageHandler = (msg: { type: string; content?: string; error?: string }) => void;

export class AgentWebSocket {
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private messageHandler: WSMessageHandler | null = null;
  private closed = false;
  
  connect(onMessage: WSMessageHandler) {
    this.messageHandler = onMessage;
    this.closed = false;
    
    if (!authToken) {
      onMessage({ type: 'error', error: 'Not authenticated' });
      return;
    }
    
    try {
      this.ws = new WebSocket(`${WS_BASE}/ws?token=${authToken}`);
      
      this.ws.onopen = () => {
        console.log('[WS] Connected');
      };
      
      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          this.messageHandler?.(msg);
        } catch (err) {
          console.error('[WS] Parse error:', err);
        }
      };
      
      this.ws.onclose = (event) => {
        console.log('[WS] Disconnected:', event.code, event.reason);
        if (!this.closed && event.code !== 4001 && event.code !== 4002) {
          // Auto reconnect after 3 seconds
          this.reconnectTimer = setTimeout(() => {
            if (!this.closed) {
              console.log('[WS] Reconnecting...');
              this.connect(this.messageHandler!);
            }
          }, 3000);
        }
      };
      
      this.ws.onerror = (err) => {
        console.error('[WS] Error:', err);
      };
    } catch (err) {
      console.error('[WS] Connection failed:', err);
      onMessage({ type: 'error', error: 'Connection failed' });
    }
  }
  
  send(message: string, appContext?: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'message', content: message, appContext }));
    } else {
      console.warn('[WS] Not connected, message not sent');
    }
  }
  
  disconnect() {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
  
  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}
