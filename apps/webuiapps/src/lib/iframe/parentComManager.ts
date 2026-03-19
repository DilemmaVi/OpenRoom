/**
 * ParentComManager - Shell 端 iframe 通信管理器
 * 
 * 运行在 Shell（主窗口），管理与所有 iframe App 的通信。
 * 接收 iframe 发来的请求，转发到后端 API 或本地存储，
 * 然后将响应返回给 iframe。
 */

import * as storage from '@/lib/storageAdapter';
import * as api from '@/lib/apiClient';
import { logger } from '@/lib/logger';

// ============ 类型定义 ============

interface MessageEnvelope {
  type: string;
  payload?: any;
  messageId?: string;
}

type EventHandler = (appId: number, payload: any, event: MessageEnvelope) => void | Promise<void>;

interface IframeApp {
  appId: number;
  appName: string;
  iframe: HTMLIFrameElement;
  window: Window;
  registered: boolean;
  registeredAt: number;
  lastActiveAt: number;
}

// ============ 状态 ============

const LOG_PREFIX = '[ParentCom]';
const apps = new Map<number, IframeApp>();
const eventHandlers = new Map<string, Set<EventHandler>>();
const userActionCallbacks = new Set<(event: any) => void>();

// ============ 初始化 ============

/**
 * 初始化父窗口通信管理器
 */
export function initParentComManager(): void {
  window.addEventListener('message', handleMessage);
  log('Initialized');
}

function log(...args: any[]) {
  console.log(LOG_PREFIX, ...args);
}

// ============ App 注册 ============

/**
 * 注册一个 iframe App
 */
export function registerIframeApp(
  appId: number,
  appName: string,
  iframe: HTMLIFrameElement
): void {
  const win = iframe.contentWindow;
  if (!win) return;
  
  apps.set(appId, {
    appId,
    appName,
    iframe,
    window: win,
    registered: false,
    registeredAt: 0,
    lastActiveAt: Date.now(),
  });
  
  log(`Registered iframe for app ${appId} (${appName})`);
}

/**
 * 注销 iframe App
 */
export function unregisterIframeApp(appId: number): void {
  apps.delete(appId);
  log(`Unregistered iframe for app ${appId}`);
}

// ============ 消息处理 ============

function handleMessage(event: MessageEvent): void {
  // 只处理来自已注册 iframe 的消息
  const appId = findAppIdByWindow(event.source as Window);
  if (appId === undefined) return;
  
  const envelope = event.data as MessageEnvelope;
  if (!envelope || !envelope.type) return;
  
  const app = apps.get(appId)!;
  app.lastActiveAt = Date.now();
  
  const { type, payload, messageId } = envelope;
  
  // 分发到事件处理器
  dispatchEventHandlers(appId, type, payload, envelope);
  
  // 处理需要响应的消息类型
  const handlers: Record<string, (appId: number, payload: any) => Promise<any> | any> = {
    handshake: handleHandshake,
    ready: handleReady,
    lifecycle: handleLifecycle,
    listFiles: handleListFiles,
    getFile: handleGetFile,
    putTextFilesByJSON: handlePutTextFiles,
    deleteFilesByPaths: handleDeleteFiles,
    searchFiles: handleSearchFiles,
    sendAgentMessage: handleSendAgentMessage,
    getUserInfo: handleGetUserInfo,
    getCharacterInfo: handleGetCharacterInfo,
    getSystemSettings: handleGetSystemSettings,
  };
  
  const handler = handlers[type];
  if (handler && messageId) {
    // 需要响应
    Promise.resolve(handler(appId, payload))
      .then((result) => {
        sendResponseToApp(appId, messageId, type, result);
      })
      .catch((err) => {
        sendResponseToApp(appId, messageId, 'error', { message: err.message });
      });
  } else if (handler) {
    // 不需要响应
    handler(appId, payload);
  }
}

function findAppIdByWindow(win: Window): number | undefined {
  for (const [appId, app] of apps) {
    if (app.window === win) return appId;
  }
  return undefined;
}

// ============ 消息发送 ============

function sendResponseToApp(appId: number, messageId: string, type: string, payload: any): void {
  const app = apps.get(appId);
  if (!app) return;
  
  app.window.postMessage({ type, payload, messageId }, '*');
}

function sendEventToApp(appId: number, type: string, payload: any): void {
  const app = apps.get(appId);
  if (!app) return;
  
  app.window.postMessage({ type, payload }, '*');
}

function broadcastToAllApps(type: string, payload: any): void {
  for (const app of apps.values()) {
    app.window.postMessage({ type, payload }, '*');
  }
}

// ============ 消息处理器 ============

function handleHandshake(appId: number, payload: any): void {
  const app = apps.get(appId);
  if (app) {
    app.registered = true;
    app.registeredAt = Date.now();
    log(`Handshake from app ${appId} (${payload?.appName})`);
  }
}

function handleReady(appId: number, payload: any): void {
  log(`App ${appId} ready`);
}

function handleLifecycle(appId: number, payload: any): void {
  log(`App ${appId} lifecycle: ${payload?.lifecycle}`);
}

async function handleListFiles(appId: number, payload: any): Promise<any> {
  try {
    return await storage.listFiles(payload?.path || '/');
  } catch (err: any) {
    logger.error('ParentCom', `listFiles error: ${err.message}`);
    return { files: [] };
  }
}

async function handleGetFile(appId: number, payload: any): Promise<any> {
  try {
    return await storage.getFile(payload?.file_path);
  } catch (err: any) {
    logger.error('ParentCom', `getFile error: ${err.message}`);
    return null;
  }
}

async function handlePutTextFiles(appId: number, payload: any): Promise<any> {
  try {
    return await storage.putTextFilesByJSON(payload);
  } catch (err: any) {
    logger.error('ParentCom', `putTextFiles error: ${err.message}`);
    return { error: err.message };
  }
}

async function handleDeleteFiles(appId: number, payload: any): Promise<any> {
  try {
    return await storage.deleteFilesByPaths(payload);
  } catch (err: any) {
    logger.error('ParentCom', `deleteFiles error: ${err.message}`);
    return { error: err.message };
  }
}

async function handleSearchFiles(appId: number, payload: any): Promise<any> {
  try {
    return await storage.searchFiles(payload);
  } catch (err: any) {
    logger.error('ParentCom', `searchFiles error: ${err.message}`);
    return { files: [] };
  }
}

function handleSendAgentMessage(appId: number, payload: any): void {
  userActionCallbacks.forEach((cb) => cb({ ...payload, appId }));
}

async function handleGetUserInfo(appId: number): Promise<any> {
  const userStr = localStorage.getItem('openroom_user');
  if (userStr) {
    try {
      const user = JSON.parse(userStr);
      return { user_id: String(user.id), nickname: user.nickname || user.username };
    } catch {}
  }
  return { user_id: 'local', nickname: 'Local User' };
}

async function handleGetCharacterInfo(): Promise<any> {
  return { character_id: 'assistant', name: 'Assistant' };
}

async function handleGetSystemSettings(): Promise<any> {
  return {
    language: { current: 'en', options: ['en', 'zh'] },
  };
}

// ============ 事件分发 ============

function dispatchEventHandlers(appId: number, type: string, payload: any, event: MessageEnvelope): void {
  const handlers = eventHandlers.get(type);
  if (handlers) {
    handlers.forEach((handler) => {
      try {
        handler(appId, payload, event);
      } catch (err) {
        console.error(`[ParentCom] Error in handler for ${type}:`, err);
      }
    });
  }
}

// ============ 公共 API ============

/**
 * 向特定 App 发送 Agent 消息
 */
export function sendAgentMessageToApp(appId: number, message: any): void {
  sendEventToApp(appId, 'agentMessage', message);
}

/**
 * 广播 OS 事件到所有 App
 */
export function broadcastOSEvent(event: any): void {
  broadcastToAllApps('osEvent', event);
}

/**
 * 监听用户 Action 回调
 */
export function onUserAction(callback: (event: any) => void): () => void {
  userActionCallbacks.add(callback);
  return () => userActionCallbacks.delete(callback);
}

/**
 * 监听 iframe 消息事件
 */
export function onIframeEvent(type: string, handler: EventHandler): () => void {
  if (!eventHandlers.has(type)) {
    eventHandlers.set(type, new Set());
  }
  eventHandlers.get(type)!.add(handler);
  
  return () => {
    eventHandlers.get(type)?.delete(handler);
  };
}

/**
 * 获取所有已注册的 App
 */
export function getRegisteredApps(): Array<{ appId: number; appName: string; registered: boolean }> {
  return Array.from(apps.values()).map((app) => ({
    appId: app.appId,
    appName: app.appName,
    registered: app.registered,
  }));
}
