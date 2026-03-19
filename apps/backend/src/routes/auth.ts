import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import { getDb } from '../services/database.js';
import { generateToken, AuthRequest } from '../middleware/auth.js';
import { strictRateLimit } from '../middleware/security.js';

const router = Router();

// 登录/注册使用严格限流
router.use(strictRateLimit);

/**
 * POST /api/auth/register
 * 用户注册
 */
router.post('/register', async (req: AuthRequest, res: Response) => {
  try {
    const { username, password, nickname } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }
    
    if (username.length < 3 || username.length > 50) {
      return res.status(400).json({ error: 'Username must be 3-50 characters' });
    }

    // 用户名只允许字母数字下划线
    if (!/^[a-zA-Z0-9_]+$/.test(username)) {
      return res.status(400).json({ error: 'Username can only contain letters, numbers, and underscores' });
    }
    
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be 6-128 characters' });
    }

    // 昵称长度限制
    if (nickname && (typeof nickname !== 'string' || nickname.length > 50)) {
      return res.status(400).json({ error: 'Nickname must be a string under 50 characters' });
    }
    
    const db = getDb();
    
    // 检查用户名是否已存在
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      return res.status(409).json({ error: 'Username already exists' });
    }
    
    // 创建用户
    const passwordHash = await bcrypt.hash(password, 10);
    const result = db.prepare(
      'INSERT INTO users (username, password_hash, nickname) VALUES (?, ?, ?)'
    ).run(username, passwordHash, nickname || username);
    
    const userId = result.lastInsertRowid as number;
    const token = generateToken({ userId, username });
    
    res.status(201).json({
      token,
      user: {
        id: userId,
        username,
        nickname: nickname || username,
      },
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/login
 * 用户登录
 */
router.post('/login', async (req: AuthRequest, res: Response) => {
  try {
    const { username, password } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }
    
    const db = getDb();
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as any;
    
    if (!user) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    
    const token = generateToken({ userId: user.id, username: user.username });
    
    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        nickname: user.nickname,
        avatar_url: user.avatar_url,
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/refresh
 * 刷新 Token
 */
router.post('/refresh', async (req: AuthRequest, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing token' });
    }
    
    // 生成新 token（即使旧 token 即将过期也允许刷新）
    const token = authHeader.slice(7);
    const jwt = await import('jsonwebtoken');
    const decoded = jwt.default.decode(token) as any;
    
    if (!decoded || !decoded.userId) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    
    const newToken = generateToken({ userId: decoded.userId, username: decoded.username });
    res.json({ token: newToken });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
