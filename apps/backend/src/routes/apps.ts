import { Router, Response } from 'express';
import { getDb } from '../services/database.js';
import { AuthRequest, authMiddleware } from '../middleware/auth.js';
import { notifyAppDataChange } from '../services/wsManager.js';

const router = Router();

// 所有 App 路由都需要认证
router.use(authMiddleware);

/**
 * GET /api/apps
 * 列出用户的所有 App 及其数据状态
 */
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const db = getDb();

    // 获取所有 App 的静态信息（从 app_registry 表或硬编码）
    const apps = getAppRegistry();
    
    // 获取用户已有数据的 App 列表
    const userDataRows = db.prepare(`
      SELECT app_id, data, updated_at FROM user_app_data WHERE user_id = ?
    `).all(userId) as any[];

    const userDataMap = new Map<number, { data: string; updated_at: string }>();
    for (const row of userDataRows) {
      userDataMap.set(row.app_id, { data: row.data, updated_at: row.updated_at });
    }

    const result = apps.map(app => ({
      ...app,
      hasData: userDataMap.has(app.appId),
      updatedAt: userDataMap.get(app.appId)?.updated_at || null,
    }));

    res.json({ apps: result });
  } catch (err) {
    console.error('List apps error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/apps/:appId/data
 * 获取指定 App 的数据
 */
router.get('/:appId/data', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const appId = parseInt(req.params.appId, 10);

    if (isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app ID' });
    }

    const db = getDb();
    const row = db.prepare(`
      SELECT data, created_at, updated_at FROM user_app_data
      WHERE user_id = ? AND app_id = ?
    `).get(userId, appId) as any;

    if (!row) {
      return res.json({ appId, data: null, exists: false });
    }

    let parsedData: any;
    try {
      parsedData = JSON.parse(row.data);
    } catch {
      parsedData = row.data;
    }

    res.json({
      appId,
      data: parsedData,
      exists: true,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  } catch (err) {
    console.error('Get app data error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/apps/:appId/data
 * 创建或更新 App 数据
 * Body: { data: any }
 */
router.put('/:appId/data', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const appId = parseInt(req.params.appId, 10);
    const { data } = req.body;

    if (isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app ID' });
    }

    if (data === undefined) {
      return res.status(400).json({ error: 'Data field is required' });
    }

    const db = getDb();
    const dataStr = typeof data === 'string' ? data : JSON.stringify(data);

    db.prepare(`
      INSERT INTO user_app_data (user_id, app_id, data, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, app_id) DO UPDATE SET
        data = ?, updated_at = CURRENT_TIMESTAMP
    `).run(userId, appId, dataStr, dataStr);

    notifyAppDataChange(userId, appId, 'update');

    res.json({ success: true, appId });
  } catch (err) {
    console.error('Put app data error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/apps/:appId/data
 * 删除 App 数据
 */
router.delete('/:appId/data', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const appId = parseInt(req.params.appId, 10);

    if (isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app ID' });
    }

    const db = getDb();
    const result = db.prepare(`
      DELETE FROM user_app_data WHERE user_id = ? AND app_id = ?
    `).run(userId, appId);

    res.json({ success: true, appId, deleted: result.changes > 0 });

    if (result.changes > 0) {
      notifyAppDataChange(userId, appId, 'delete');
    }
  } catch (err) {
    console.error('Delete app data error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/apps/:appId/data/patch
 * 部分更新 App 数据（JSON merge）
 * Body: { patch: object }
 */
router.post('/:appId/data/patch', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const appId = parseInt(req.params.appId, 10);
    const { patch } = req.body;

    if (isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app ID' });
    }

    if (!patch || typeof patch !== 'object') {
      return res.status(400).json({ error: 'Patch object is required' });
    }

    const db = getDb();
    const existing = db.prepare(`
      SELECT data FROM user_app_data WHERE user_id = ? AND app_id = ?
    `).get(userId, appId) as any;

    let merged: any;
    if (existing) {
      try {
        const current = JSON.parse(existing.data);
        merged = { ...current, ...patch };
      } catch {
        merged = patch;
      }
    } else {
      merged = patch;
    }

    const dataStr = JSON.stringify(merged);
    db.prepare(`
      INSERT INTO user_app_data (user_id, app_id, data, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, app_id) DO UPDATE SET
        data = ?, updated_at = CURRENT_TIMESTAMP
    `).run(userId, appId, dataStr, dataStr);

    notifyAppDataChange(userId, appId, 'update');

    res.json({ success: true, appId, data: merged });
  } catch (err) {
    console.error('Patch app data error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============ App Registry（静态定义，与前端 APP_STATIC_REGISTRY 对齐）===========

interface AppInfo {
  appId: number;
  appName: string;
  displayName: string;
  route: string;
}

function getAppRegistry(): AppInfo[] {
  return [
    { appId: 1, appName: 'os', displayName: 'OS', route: '/home' },
    { appId: 2, appName: 'twitter', displayName: 'Twitter', route: '/twitter' },
    { appId: 3, appName: 'musicPlayer', displayName: 'Music Player', route: '/musicPlayer' },
    { appId: 4, appName: 'diary', displayName: 'Diary', route: '/diary' },
    { appId: 8, appName: 'album', displayName: 'Album', route: '/album' },
    { appId: 9, appName: 'gomoku', displayName: 'Gomoku', route: '/gomoku' },
    { appId: 10, appName: 'freecell', displayName: 'FreeCell', route: '/freecell' },
    { appId: 11, appName: 'email', displayName: 'Email', route: '/email' },
    { appId: 12, appName: 'chess', displayName: 'Chess', route: '/chess' },
    { appId: 13, appName: 'evidencevault', displayName: 'Evidence Vault', route: '/evidencevault' },
    { appId: 14, appName: 'cyberNews', displayName: 'CyberNews', route: '/cyberNews' },
  ];
}

/**
 * 导出 App 注册表供 Agent 模块使用
 */
export { getAppRegistry, AppInfo };

export default router;
