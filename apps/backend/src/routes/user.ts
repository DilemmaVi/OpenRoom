import { Router, Response } from 'express';
import { getDb } from '../services/database.js';
import { AuthRequest, authMiddleware } from '../middleware/auth.js';
import { broadcastToUser } from '../services/wsManager.js';

const router = Router();

router.use(authMiddleware);

/**
 * GET /api/user/profile
 * 获取当前用户资料
 */
router.get('/profile', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const db = getDb();
    const user = db.prepare(`
      SELECT id, username, nickname, avatar_url, settings, created_at, updated_at
      FROM users WHERE id = ?
    `).get(userId) as any;

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let settings: any = {};
    try { settings = JSON.parse(user.settings || '{}'); } catch { settings = {}; }

    res.json({
      id: user.id,
      username: user.username,
      nickname: user.nickname,
      avatarUrl: user.avatar_url,
      settings,
      createdAt: user.created_at,
      updatedAt: user.updated_at,
    });
  } catch (err) {
    console.error('Get profile error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/user/profile
 * 更新用户资料
 */
router.put('/profile', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { nickname, avatarUrl } = req.body;
    const db = getDb();

    const updates: string[] = [];
    const params: any[] = [];

    if (nickname !== undefined) {
      updates.push('nickname = ?');
      params.push(nickname);
    }
    if (avatarUrl !== undefined) {
      updates.push('avatar_url = ?');
      params.push(avatarUrl);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    updates.push('updated_at = CURRENT_TIMESTAMP');
    params.push(userId);

    db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);

    res.json({ success: true });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/user/settings
 * 获取用户设置
 */
router.get('/settings', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const db = getDb();
    const row = db.prepare('SELECT settings FROM users WHERE id = ?').get(userId) as any;

    let settings: any = {};
    try { settings = JSON.parse(row?.settings || '{}'); } catch { settings = {}; }

    res.json({ settings });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/user/settings
 * 更新用户设置（整体替换）
 */
router.put('/settings', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { settings } = req.body;

    if (!settings || typeof settings !== 'object') {
      return res.status(400).json({ error: 'Settings object is required' });
    }

    const db = getDb();
    db.prepare(`
      UPDATE users SET settings = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(JSON.stringify(settings), userId);

    // 广播设置变更
    broadcastToUser(userId, { type: 'settings_updated', settings });

    res.json({ success: true, settings });
  } catch (err) {
    console.error('Update settings error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/user/settings/patch
 * 部分更新用户设置（JSON merge）
 */
router.post('/settings/patch', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { patch } = req.body;

    if (!patch || typeof patch !== 'object') {
      return res.status(400).json({ error: 'Patch object is required' });
    }

    const db = getDb();
    const row = db.prepare('SELECT settings FROM users WHERE id = ?').get(userId) as any;

    let current: any = {};
    try { current = JSON.parse(row?.settings || '{}'); } catch { current = {}; }

    const merged = { ...current, ...patch };

    db.prepare(`
      UPDATE users SET settings = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(JSON.stringify(merged), userId);

    // 广播设置变更
    broadcastToUser(userId, { type: 'settings_updated', settings: merged });

    res.json({ success: true, settings: merged });
  } catch (err) {
    console.error('Patch settings error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
