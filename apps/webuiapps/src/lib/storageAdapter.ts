/**
 * Storage Adapter
 * 
 * 统一存储接口，自动选择：
 * - 未登录：使用 IndexedDB（本地存储）
 * - 已登录：使用后端 API（云端存储 + 本地缓存）
 */

import * as idb from './diskStorage';
import * as api from './apiClient';

// 当前模式
let useBackend = false;

/**
 * 初始化存储适配器
 * 检查登录状态，决定使用哪种存储
 */
export function initStorage() {
  useBackend = api.isAuthenticated();
  console.log(`[Storage] Mode: ${useBackend ? 'Backend API' : 'IndexedDB'}`);
  
  // 监听登录状态变化
  window.addEventListener('storage', (e) => {
    if (e.key === 'openroom_token') {
      useBackend = !!e.newValue;
      console.log(`[Storage] Mode changed: ${useBackend ? 'Backend API' : 'IndexedDB'}`);
    }
  });
}

/**
 * 列出目录文件
 */
export async function listFiles(path: string): Promise<any> {
  if (useBackend) {
    try {
      const res = await api.listFiles(path);
      return { files: res.files.map(f => ({
        name: f.file_name,
        path: `${f.file_path}/${f.file_name}`,
        type: 'file',
        size: f.size,
        modified: f.updated_at,
      }))};
    } catch (err) {
      console.error('[Storage] Backend listFiles failed, falling back to IndexedDB:', err);
      return idb.listFiles(path);
    }
  }
  return idb.listFiles(path);
}

/**
 * 获取文件内容
 */
export async function getFile(filePath: string): Promise<any> {
  if (useBackend) {
    try {
      const res = await api.getFile(filePath);
      return { content: res.content, path: res.path };
    } catch (err) {
      console.error('[Storage] Backend getFile failed, falling back to IndexedDB:', err);
      return idb.getFile(filePath);
    }
  }
  return idb.getFile(filePath);
}

/**
 * 保存文件（批量）
 */
export async function putTextFilesByJSON(data: {
  files: Array<{ path?: string; name?: string; content?: string }>;
}) {
  if (useBackend) {
    try {
      const files = data.files
        .filter(f => f.path && f.name && f.content !== undefined)
        .map(f => ({
          path: f.path!,
          name: f.name!,
          content: f.content!,
        }));
      
      if (files.length > 0) {
        await api.putFilesBatch(files);
      }
      return;
    } catch (err) {
      console.error('[Storage] Backend putFiles failed, falling back to IndexedDB:', err);
    }
  }
  return idb.putTextFilesByJSON(data);
}

/**
 * 删除文件
 */
export async function deleteFilesByPaths(data: { file_paths: string[] }) {
  if (useBackend) {
    try {
      await api.deleteFiles(data.file_paths);
      return;
    } catch (err) {
      console.error('[Storage] Backend deleteFiles failed, falling back to IndexedDB:', err);
    }
  }
  return idb.deleteFilesByPaths(data);
}

/**
 * 搜索文件
 */
export async function searchFiles(data: { query: string }): Promise<any> {
  if (useBackend) {
    try {
      const res = await api.searchFiles(data.query);
      return { files: res.files };
    } catch (err) {
      console.error('[Storage] Backend searchFiles failed, falling back to IndexedDB:', err);
    }
  }
  return idb.searchFiles(data);
}

/**
 * 切换到后端模式（登录后调用）
 */
export function enableBackendMode() {
  useBackend = true;
  console.log('[Storage] Switched to Backend API mode');
}

/**
 * 切换到本地模式（登出后调用）
 */
export function enableLocalMode() {
  useBackend = false;
  console.log('[Storage] Switched to IndexedDB mode');
}

export { useBackend };
