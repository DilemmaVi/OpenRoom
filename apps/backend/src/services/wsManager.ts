/**
 * WebSocket Connection Manager
 * Manages connected clients and provides broadcast capabilities.
 */

import { WebSocket } from 'ws';

export interface WSClient {
  ws: WebSocket;
  userId: number;
}

const wsClients = new Map<WebSocket, WSClient>();

export function addClient(ws: WebSocket, userId: number) {
  wsClients.set(ws, { ws, userId });
}

export function removeClient(ws: WebSocket) {
  wsClients.delete(ws);
}

export function getClientCount(): number {
  return wsClients.size;
}

/**
 * 广播消息给指定用户的所有连接
 */
export function broadcastToUser(userId: number, message: any) {
  const data = JSON.stringify(message);
  for (const [, client] of wsClients) {
    if (client.userId === userId && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

/**
 * 广播消息给所有连接的用户
 */
export function broadcastAll(message: any) {
  const data = JSON.stringify(message);
  for (const [, client] of wsClients) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

/**
 * 通知用户文件变更
 */
export function notifyFileChange(userId: number, filePath: string, fileName: string, action: 'create' | 'update' | 'delete') {
  broadcastToUser(userId, {
    type: 'file_changed',
    filePath,
    fileName,
    action,
    timestamp: new Date().toISOString(),
  });
}

/**
 * 通知用户 App 数据变更
 */
export function notifyAppDataChange(userId: number, appId: number, action: 'update' | 'delete') {
  broadcastToUser(userId, {
    type: 'app_data_changed',
    appId,
    action,
    timestamp: new Date().toISOString(),
  });
}
