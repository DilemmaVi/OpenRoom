import { Router, Response } from 'express';
import { getDb } from '../services/database.js';
import { AuthRequest, authMiddleware } from '../middleware/auth.js';
import { notifyFileChange } from '../services/wsManager.js';

const router = Router();

// 所有文件路由都需要认证
router.use(authMiddleware);

/**
 * GET /api/files
 * 列出目录下的文件
 * Query: path (目录路径)
 */
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const filePath = (req.query.path as string) || '/';
    
    const db = getDb();
    const files = db.prepare(`
      SELECT file_path, file_name, content_type, size, created_at, updated_at
      FROM user_files
      WHERE user_id = ? AND file_path = ?
      ORDER BY file_name
    `).all(userId, filePath);
    
    res.json({ files, path: filePath });
  } catch (err) {
    console.error('List files error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/files/content
 * 获取文件内容
 * Query: path (完整文件路径，如 /twitter/posts/123.json)
 */
router.get('/content', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const fullPath = req.query.path as string;
    
    if (!fullPath) {
      return res.status(400).json({ error: 'Path is required' });
    }
    
    // 解析路径：/path/to/file.json -> path=/path/to, file=file.json
    const lastSlash = fullPath.lastIndexOf('/');
    const filePath = lastSlash > 0 ? fullPath.slice(0, lastSlash) : '/';
    const fileName = lastSlash >= 0 ? fullPath.slice(lastSlash + 1) : fullPath;
    
    const db = getDb();
    const file = db.prepare(`
      SELECT content, content_type, size
      FROM user_files
      WHERE user_id = ? AND file_path = ? AND file_name = ?
    `).get(userId, filePath, fileName) as any;
    
    if (!file) {
      return res.status(404).json({ error: 'File not found' });
    }
    
    res.json({
      path: fullPath,
      content: file.content,
      content_type: file.content_type,
      size: file.size,
    });
  } catch (err) {
    console.error('Get file error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/files
 * 创建或更新文件
 * Body: { path, name, content, content_type? }
 */
router.put('/', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { path: filePath, name: fileName, content, content_type } = req.body;
    
    if (!filePath || !fileName) {
      return res.status(400).json({ error: 'Path and name are required' });
    }
    
    const db = getDb();
    const size = Buffer.byteLength(content || '', 'utf-8');
    
    db.prepare(`
      INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, file_path, file_name)
      DO UPDATE SET content = ?, content_type = ?, size = ?, updated_at = CURRENT_TIMESTAMP
    `).run(
      userId, filePath, fileName, content, content_type || 'text/plain', size,
      content, content_type || 'text/plain', size
    );
    
    res.json({
      success: true,
      file: { path: filePath, name: fileName, size },
    });

    notifyFileChange(userId, filePath, fileName, 'update');
  } catch (err) {
    console.error('Put file error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/files/batch
 * 批量创建/更新文件
 * Body: { files: [{ path, name, content, content_type? }] }
 */
router.put('/batch', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { files } = req.body;
    
    if (!Array.isArray(files)) {
      return res.status(400).json({ error: 'Files array is required' });
    }
    
    const db = getDb();
    const stmt = db.prepare(`
      INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, file_path, file_name)
      DO UPDATE SET content = ?, content_type = ?, size = ?, updated_at = CURRENT_TIMESTAMP
    `);
    
    const transaction = db.transaction((files: any[]) => {
      for (const file of files) {
        const size = Buffer.byteLength(file.content || '', 'utf-8');
        stmt.run(
          userId, file.path, file.name, file.content, file.content_type || 'text/plain', size,
          file.content, file.content_type || 'text/plain', size
        );
      }
    });
    
    transaction(files);
    
    res.json({ success: true, count: files.length });

    // 异步广播文件变更
    for (const file of files) {
      notifyFileChange(userId, file.path, file.name, 'update');
    }
  } catch (err) {
    console.error('Batch put files error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/files
 * 删除文件
 * Body: { paths: string[] }  // 完整路径列表
 */
router.delete('/', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { paths } = req.body;
    
    if (!Array.isArray(paths)) {
      return res.status(400).json({ error: 'Paths array is required' });
    }
    
    const db = getDb();
    const stmt = db.prepare(`
      DELETE FROM user_files
      WHERE user_id = ? AND file_path = ? AND file_name = ?
    `);
    
    const transaction = db.transaction((paths: string[]) => {
      for (const fullPath of paths) {
        const lastSlash = fullPath.lastIndexOf('/');
        const filePath = lastSlash > 0 ? fullPath.slice(0, lastSlash) : '/';
        const fileName = lastSlash >= 0 ? fullPath.slice(lastSlash + 1) : fullPath;
        stmt.run(userId, filePath, fileName);
      }
    });
    
    transaction(paths);

    res.json({ success: true, count: paths.length });

    // 异步广播文件删除
    for (const fullPath of paths) {
      const lastSlash = fullPath.lastIndexOf('/');
      const dirPath = lastSlash > 0 ? fullPath.slice(0, lastSlash) : '/';
      const fileName = lastSlash >= 0 ? fullPath.slice(lastSlash + 1) : fullPath;
      notifyFileChange(userId, dirPath, fileName, 'delete');
    }
  } catch (err) {
    console.error('Delete files error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/files/search
 * 搜索文件
 * Query: q (搜索关键词)
 */
router.get('/search', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const query = req.query.q as string;
    
    if (!query) {
      return res.status(400).json({ error: 'Query is required' });
    }
    
    const db = getDb();
    const files = db.prepare(`
      SELECT file_path, file_name, content_type, size, updated_at
      FROM user_files
      WHERE user_id = ? AND (file_name LIKE ? OR content LIKE ?)
      ORDER BY updated_at DESC
      LIMIT 50
    `).all(userId, `%${query}%`, `%${query}%`);
    
    res.json({ files, query });
  } catch (err) {
    console.error('Search files error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/files/tree
 * 递归返回目录树
 * Query: path (根目录路径，默认 /), maxDepth (最大深度，默认 3)
 */
router.get('/tree', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const rootPath = (req.query.path as string) || '/';
    const maxDepth = Math.min(parseInt(req.query.maxDepth as string) || 3, 10);

    const db = getDb();

    // 获取用户所有文件
    const allFiles = db.prepare(`
      SELECT file_path, file_name, content_type, size, updated_at
      FROM user_files WHERE user_id = ?
      ORDER BY file_path, file_name
    `).all(userId) as any[];

    // 构建树结构
    interface TreeNode {
      name: string;
      path: string;
      type: 'file' | 'directory';
      size?: number;
      contentType?: string;
      updatedAt?: string;
      children?: TreeNode[];
    }

    const root: TreeNode = { name: '/', path: '/', type: 'directory', children: [] };
    const dirMap = new Map<string, TreeNode>();
    dirMap.set('/', root);

    // 先创建所有目录节点
    for (const file of allFiles) {
      const dirPath = file.file_path;
      if (!dirMap.has(dirPath)) {
        const parts = dirPath.split('/').filter(Boolean);
        let current = '/';
        for (const part of parts) {
          const parentPath = current;
          current = current === '/' ? `/${part}` : `${current}/${part}`;
          if (!dirMap.has(current)) {
            const node: TreeNode = { name: part, path: current, type: 'directory', children: [] };
            dirMap.set(current, node);
            const parent = dirMap.get(parentPath);
            if (parent?.children) parent.children.push(node);
          }
        }
      }
    }

    // 添加文件节点
    for (const file of allFiles) {
      if (!file.file_path.startsWith(rootPath) && rootPath !== '/') continue;

      const depth = file.file_path.split('/').filter(Boolean).length;
      const rootDepth = rootPath === '/' ? 0 : rootPath.split('/').filter(Boolean).length;
      if (depth - rootDepth > maxDepth) continue;

      const parent = dirMap.get(file.file_path);
      if (parent?.children) {
        parent.children.push({
          name: file.file_name,
          path: `${file.file_path}/${file.file_name}`,
          type: 'file',
          size: file.size,
          contentType: file.content_type,
          updatedAt: file.updated_at,
        });
      }
    }

    // 递归剪枝：只保留 rootPath 下的内容
    function findNode(path: string, node: TreeNode): TreeNode | null {
      if (node.path === path) return node;
      if (node.children) {
        for (const child of node.children) {
          const found = findNode(path, child);
          if (found) return found;
        }
      }
      return null;
    }

    const result = rootPath === '/' ? root : findNode(rootPath, root) || { name: rootPath, path: rootPath, type: 'directory', children: [] };

    res.json({ tree: result });
  } catch (err) {
    console.error('File tree error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/files/move
 * 移动/重命名文件
 * Body: { fromPath, toPath }  // 完整路径
 */
router.post('/move', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { fromPath, toPath } = req.body;

    if (!fromPath || !toPath) {
      return res.status(400).json({ error: 'fromPath and toPath are required' });
    }

    const fromSlash = fromPath.lastIndexOf('/');
    const fromDir = fromSlash > 0 ? fromPath.slice(0, fromSlash) : '/';
    const fromName = fromSlash >= 0 ? fromPath.slice(fromSlash + 1) : fromPath;

    const toSlash = toPath.lastIndexOf('/');
    const toDir = toSlash > 0 ? toPath.slice(0, toSlash) : '/';
    const toName = toSlash >= 0 ? toPath.slice(toSlash + 1) : toPath;

    const db = getDb();

    // 检查源文件是否存在
    const existing = db.prepare(`
      SELECT content, content_type, size FROM user_files
      WHERE user_id = ? AND file_path = ? AND file_name = ?
    `).get(userId, fromDir, fromName) as any;

    if (!existing) {
      return res.status(404).json({ error: 'Source file not found' });
    }

    // 删除源，插入目标（原子事务）
    const transaction = db.transaction(() => {
      db.prepare('DELETE FROM user_files WHERE user_id = ? AND file_path = ? AND file_name = ?')
        .run(userId, fromDir, fromName);
      db.prepare(`
        INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `).run(userId, toDir, toName, existing.content, existing.content_type, existing.size);
    });

    transaction();

    // 通知前端
    notifyFileChange(userId, fromDir, fromName, 'delete');
    notifyFileChange(userId, toDir, toName, 'create');

    res.json({ success: true, from: fromPath, to: toPath });
  } catch (err) {
    console.error('Move file error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/files/copy
 * 复制文件
 * Body: { fromPath, toPath }  // 完整路径
 */
router.post('/copy', (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { fromPath, toPath } = req.body;

    if (!fromPath || !toPath) {
      return res.status(400).json({ error: 'fromPath and toPath are required' });
    }

    const fromSlash = fromPath.lastIndexOf('/');
    const fromDir = fromSlash > 0 ? fromPath.slice(0, fromSlash) : '/';
    const fromName = fromSlash >= 0 ? fromPath.slice(fromSlash + 1) : fromPath;

    const toSlash = toPath.lastIndexOf('/');
    const toDir = toSlash > 0 ? toPath.slice(0, toSlash) : '/';
    const toName = toSlash >= 0 ? toPath.slice(toSlash + 1) : toPath;

    const db = getDb();

    const source = db.prepare(`
      SELECT content, content_type, size FROM user_files
      WHERE user_id = ? AND file_path = ? AND file_name = ?
    `).get(userId, fromDir, fromName) as any;

    if (!source) {
      return res.status(404).json({ error: 'Source file not found' });
    }

    db.prepare(`
      INSERT INTO user_files (user_id, file_path, file_name, content, content_type, size, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, file_path, file_name)
      DO UPDATE SET content = ?, content_type = ?, size = ?, updated_at = CURRENT_TIMESTAMP
    `).run(userId, toDir, toName, source.content, source.content_type, source.size,
           source.content, source.content_type, source.size);

    notifyFileChange(userId, toDir, toName, 'create');

    res.json({ success: true, from: fromPath, to: toPath });
  } catch (err) {
    console.error('Copy file error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
