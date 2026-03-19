/**
 * 安全中间件集合
 * - Rate Limiting
 * - 输入验证
 * - 请求日志
 */

import { Request, Response, NextFunction } from 'express';

// ============ Rate Limiting ============

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();

/**
 * 清理过期条目（每 5 分钟执行一次）
 */
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateLimitStore) {
    if (now > entry.resetAt) rateLimitStore.delete(key);
  }
}, 5 * 60 * 1000);

/**
 * 通用速率限制中间件
 */
export function rateLimit(options: { windowMs: number; max: number; message?: string }) {
  const { windowMs, max, message = 'Too many requests, please try again later.' } = options;

  return (req: Request, res: Response, next: NextFunction) => {
    const key = (req as any).userId
      ? `user:${(req as any).userId}`
      : `ip:${req.ip || req.socket.remoteAddress}`;

    const now = Date.now();
    let entry = rateLimitStore.get(key);

    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + windowMs };
      rateLimitStore.set(key, entry);
    } else {
      entry.count++;
    }

    // 设置响应头
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    res.set('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: message });
    }

    next();
  };
}

/**
 * 严格限制（登录/注册）：15 分钟内最多 10 次
 */
export const strictRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many attempts. Please try again in 15 minutes.',
});

/**
 * 普通 API 限制：1 分钟内最多 60 次
 */
export const apiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
});

/**
 * Agent 聊天限制：1 分钟内最多 20 次（LLM 调用较重）
 */
export const agentRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: 'Agent rate limit exceeded. Please wait before sending more messages.',
});

// ============ 输入验证 ============

/**
 * 验证请求体大小和 JSON 格式
 */
export function validateJsonBody(maxKeys: number = 50) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'DELETE') return next();

    if (req.body && typeof req.body === 'object') {
      const keyCount = Object.keys(req.body).length;
      if (keyCount > maxKeys) {
        return res.status(400).json({ error: `Request body too complex (max ${maxKeys} keys)` });
      }
    }

    next();
  };
}

/**
 * 验证字符串字段
 */
export function sanitizeString(value: any, maxLength: number = 1000): string | null {
  if (typeof value !== 'string') return null;
  // 移除 null bytes
  const cleaned = value.replace(/\0/g, '');
  if (cleaned.length > maxLength) return null;
  return cleaned;
}

/**
 * 验证路径参数（防路径遍历）
 */
export function validatePath(req: Request, res: Response, next: NextFunction) {
  const path = req.query.path as string || req.body?.path;
  if (path) {
    // 检查路径遍历
    if (path.includes('..') || path.includes('\0')) {
      return res.status(400).json({ error: 'Invalid path: path traversal detected' });
    }
    // 路径必须以 / 开头
    if (!path.startsWith('/')) {
      return res.status(400).json({ error: 'Path must start with /' });
    }
  }
  next();
}

/**
 * 验证文件名
 */
export function validateFileName(name: string): boolean {
  if (!name || name.length > 255) return false;
  if (name.includes('\0') || name.includes('..')) return false;
  // 不允许纯空格或特殊字符开头
  if (/^\s+$/.test(name)) return false;
  return true;
}

// ============ 安全 Headers ============

/**
 * 设置安全响应头
 */
export function securityHeaders(req: Request, res: Response, next: NextFunction) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('X-XSS-Protection', '1; mode=block');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
}

// ============ 请求日志 ============

/**
 * 简单的请求日志中间件
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  const { method, url } = req;

  res.on('finish', () => {
    const duration = Date.now() - start;
    const status = res.statusCode;
    const userId = (req as any).userId || 'anonymous';

    // 只记录非健康检查请求
    if (url !== '/api/health') {
      console.log(`[${new Date().toISOString()}] ${method} ${url} ${status} ${duration}ms user=${userId}`);
    }
  });

  next();
}
