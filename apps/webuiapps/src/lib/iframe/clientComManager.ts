/**
 * ClientComManager - iframe 端通信管理器
 * 
 * 运行在 iframe 内部，通过 postMessage 与父窗口通信。
 * 替代原版 @gui/vibe-container 的 ClientComManager。
 * 
 * 实现了与原版相同的接口，让 App 代码无需修改即可运行在 iframe 沙箱中。
 */

// ============ 类型定义 ============

export enum AppLifecycle {
  LOADING = 1,
  DOM_READY = 2,
  LOADED = 3,
  ERROR = 4,
  UNLOADING = 5,
  DESTROYED = 6,
}

interface MessageEnvelope {
  type: string;
  payload?: any;
  messageId?: string;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

type EventHandler = (payload: any, event: MessageEnvelope) => void | Promise<void>;

// ============ 日志 ============

const LOG_PREFIX = '[ClientCom]';
function log(...args: any[]) {
  console.log(LOG_PREFIX, ...args);
}

// ============ App 信息 ============

let _appId: number = 0;
let _appName: string = '';
let _messageIdCounter = 0;
const pendingRequests = new Map<string, PendingRequest>();
const eventHandlers = new Map<string, Set<EventHandler>>();

// ============ 初始化 ============

/**
 * 初始化通信管理器，从 URL 查询参数获取 app 信息
 */
export function initClientComManager(): void {
  const params = new URLSearchParams(window.location.search);
  _appId = parseInt(params.get('appId') || '0', 10);
  _appName = params.get('appName') || '';
  
  log(`Init: appId=${_appId}, appName=${_appName}`);
  
  // 监听来自父窗口的消息
  window.addEventListener('message', handleMessage);
  
  // 发送握手消息
  sendToParent('handshake', {
    appId: _appId,
    appName: _appName,
    url: window.location.href,
  });
  
  // 报告生命周期
  reportLifecycle(AppLifecycle.LOADING);
  
  // 监听 unload
  window.addEventListener('beforeunload', () => {
    sendToParent('lifecycle', { appId: _appId, lifecycle: AppLifecycle.UNLOADING });
  });
}

function generateMessageId(): string {
  return `iframe-${++_messageIdCounter}-${Date.now()}`;
}

// ============ 消息发送 ============

function sendToParent(type: string, payload?: any): string {
  const messageId = generateMessageId();
  const envelope: MessageEnvelope = { type, payload, messageId };
  window.parent.postMessage(envelope, '*');
  return messageId;
}

// ============ 消息接收 ============

function handleMessage(event: MessageEvent): void {
  if (event.source === window) return; // 忽略自身消息
  
  const envelope = event.data as MessageEnvelope;
  if (!envelope || !envelope.type) return;
  
  const { type, payload, messageId } = envelope;
  
  // 处理响应消息（带 messageId 的响应）
  if (messageId && pendingRequests.has(messageId)) {
    const pending = pendingRequests.get(messageId)!;
    pendingRequests.delete(messageId);
    clearTimeout(pending.timer);
    
    if (type === 'error') {
      pending.reject(new Error(payload?.message || 'Unknown error'));
    } else {
      pending.resolve(payload);
    }
    return;
  }
  
  // 分发事件处理
  const handlers = eventHandlers.get(type);
  if (handlers) {
    handlers.forEach((handler) => {
      try {
        handler(payload, envelope);
      } catch (err) {
        console.error(`[ClientCom] Error in handler for ${type}:`, err);
      }
    });
  }
}

// ============ 生命周期 ============

export function reportLifecycle(lifecycle: AppLifecycle, error?: string): void {
  sendToParent('lifecycle', { appId: _appId, lifecycle, error });
}

export function ready(): void {
  reportLifecycle(AppLifecycle.LOADED);
  sendToParent('ready', { appId: _appId, appName: _appName });
}

// ============ 文件操作 ============

export async function listFiles(path: string): Promise<any> {
  const messageId = sendToParent('listFiles', { path, appId: _appId });
  return createRequest(messageId, 'listFiles');
}

export async function getFile(filePath: string): Promise<any> {
  const messageId = sendToParent('getFile', { file_path: filePath, appId: _appId });
  return createRequest(messageId, 'getFile');
}

export async function putTextFilesByJSON(data: any): Promise<any> {
  const messageId = sendToParent('putTextFilesByJSON', { ...data, appId: _appId });
  return createRequest(messageId, 'putTextFilesByJSON');
}

export async function deleteFilesByPaths(data: { file_paths: string[] }): Promise<any> {
  const messageId = sendToParent('deleteFilesByPaths', { ...data, appId: _appId });
  return createRequest(messageId, 'deleteFilesByPaths');
}

export async function searchFiles(query: string): Promise<any> {
  const messageId = sendToParent('searchFiles', { query, appId: _appId });
  return createRequest(messageId, 'searchFiles');
}

// ============ Agent 通信 ============

export function sendAgentMessage(event: any): void {
  sendToParent('sendAgentMessage', { ...event, appId: _appId });
}

export function onAgentMessage(callback: EventHandler): () => void {
  return addEventHandler('agentMessage', callback);
}

// ============ 用户信息 ============

export async function getUserInfo(): Promise<any> {
  const messageId = sendToParent('getUserInfo', { appId: _appId });
  return createRequest(messageId, 'getUserInfo');
}

export async function getCharacterInfo(): Promise<any> {
  const messageId = sendToParent('getCharacterInfo', { appId: _appId });
  return createRequest(messageId, 'getCharacterInfo');
}

export async function getSystemSettings(): Promise<any> {
  const messageId = sendToParent('getSystemSettings', { appId: _appId });
  return createRequest(messageId, 'getSystemSettings');
}

// ============ OS 事件 ============

export function onOSEvent(callback: EventHandler): () => void {
  return addEventHandler('osEvent', callback);
}

// ============ 内部辅助 ============

function createRequest(messageId: string, requestType: string, timeout = 30000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(messageId);
      reject(new Error(`Timeout waiting for ${requestType} response`));
    }, timeout);
    
    pendingRequests.set(messageId, { resolve, reject, timer });
  });
}

function addEventHandler(type: string, handler: EventHandler): () => void {
  if (!eventHandlers.has(type)) {
    eventHandlers.set(type, new Set());
  }
  eventHandlers.get(type)!.add(handler);
  
  return () => {
    eventHandlers.get(type)?.delete(handler);
  };
}

// ============ 导出默认实例 ============

export const clientComManager = {
  init: initClientComManager,
  ready,
  reportLifecycle,
  listFiles,
  getFile,
  putTextFilesByJSON,
  deleteFilesByPaths,
  searchFiles,
  sendAgentMessage,
  onAgentMessage,
  getUserInfo,
  getCharacterInfo,
  getSystemSettings,
  onOSEvent,
};
