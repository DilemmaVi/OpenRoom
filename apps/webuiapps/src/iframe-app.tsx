/**
 * iframe App 入口
 * 
 * 在 iframe 内运行，加载对应的 App 组件。
 * 通过 URL 查询参数获取 appId，然后动态加载对应的 App 代码。
 */

import React, { useEffect, useState, Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { initClientComManager, reportLifecycle, ready, AppLifecycle } from './lib/iframe/clientComManager';

// App ID 到源目录的映射（与 appRegistry.ts 保持同步）
const APP_ID_TO_SOURCE_DIR: Record<number, string> = {
  2: 'Twitter',
  3: 'MusicApp',
  4: 'Diary',
  8: 'Album',
  9: 'Gomoku',
  10: 'FreeCell',
  11: 'Email',
  12: 'Chess',
  13: 'EvidenceVault',
  14: 'CyberNews',
};

// 动态发现所有 App 页面组件
const pageModules = import.meta.glob('./pages/*/index.tsx') as Record<
  string,
  () => Promise<{ default: React.ComponentType }>
>;

// 构建 appId → lazy component 映射
const APP_COMPONENTS: Record<number, React.LazyExoticComponent<React.ComponentType>> = {};
for (const [path, loader] of Object.entries(pageModules)) {
  const dirMatch = path.match(/\/pages\/([^/]+)\//);
  if (!dirMatch) continue;
  const dirName = dirMatch[1];
  // 找到对应的 appId
  for (const [appIdStr, sourceDir] of Object.entries(APP_ID_TO_SOURCE_DIR)) {
    if (sourceDir === dirName) {
      APP_COMPONENTS[parseInt(appIdStr)] = lazy(loader);
    }
  }
}

// ============ 主组件 ============

function IframeApp() {
  const [error, setError] = useState<string | null>(null);
  const [appId, setAppId] = useState<number>(0);

  useEffect(() => {
    // 初始化通信
    initClientComManager();
    
    // 从 URL 获取 appId
    const params = new URLSearchParams(window.location.search);
    const id = parseInt(params.get('appId') || '0', 10);
    setAppId(id);
    
    if (!id) {
      setError('Missing appId parameter');
      reportLifecycle(AppLifecycle.ERROR, 'Missing appId parameter');
      return;
    }
    
    if (!APP_COMPONENTS[id]) {
      setError(`Unknown appId: ${id}`);
      reportLifecycle(AppLifecycle.ERROR, `Unknown appId: ${id}`);
      return;
    }
    
    reportLifecycle(AppLifecycle.DOM_READY);
  }, []);

  if (error) {
    return (
      <div style={{ padding: 20, color: '#ef4444', fontSize: 13 }}>
        Error: {error}
      </div>
    );
  }

  const AppComp = APP_COMPONENTS[appId];
  if (!AppComp) {
    return (
      <div style={{ padding: 20, color: 'rgba(255,255,255,0.5)', fontSize: 14 }}>
        Loading...
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div style={{ padding: 20, color: 'rgba(255,255,255,0.5)', fontSize: 14 }}>
          Loading App...
        </div>
      }
    >
      <AppCompWrapper AppComp={AppComp} />
    </Suspense>
  );
}

// App 组件包装器，加载完成后报告 ready
function AppCompWrapper({ AppComp }: { AppComp: React.ComponentType }) {
  useEffect(() => {
    // 延迟一点确保渲染完成
    const timer = setTimeout(() => {
      ready();
    }, 100);
    return () => clearTimeout(timer);
  }, []);

  return <AppComp />;
}

// ============ 挂载 ============

// 隐藏 loading
const loadingEl = document.getElementById('loading');
if (loadingEl) loadingEl.style.display = 'none';

const root = document.getElementById('root');
if (root) {
  ReactDOM.createRoot(root).render(<IframeApp />);
}
