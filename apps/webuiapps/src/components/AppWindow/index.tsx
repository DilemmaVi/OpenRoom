import React, { useRef, useCallback, useEffect, useState } from 'react';
import { X, Minus } from 'lucide-react';
import {
  type WindowState,
  closeWindow,
  focusWindow,
  minimizeWindow,
  moveWindow,
  resizeWindow,
} from '@/lib/windowManager';
import { getAppDisplayName } from '@/lib/appRegistry';
import { registerIframeApp, unregisterIframeApp } from '@/lib/iframe/parentComManager';
import { reportUserOsAction } from '@/lib/vibeContainerMock';
import styles from './index.module.scss';

// App ID 到 appName 映射（与 appRegistry.ts 保持同步）
const APP_ID_TO_NAME: Record<number, string> = {
  2: 'twitter',
  3: 'musicPlayer',
  4: 'diary',
  8: 'album',
  9: 'gomoku',
  10: 'freecell',
  11: 'email',
  12: 'chess',
  13: 'evidencevault',
  14: 'cyberNews',
};

interface Props {
  win: WindowState;
}

const AppWindow: React.FC<Props> = ({ win }) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; winX: number; winY: number } | null>(null);
  const resizeRef = useRef<{ startX: number; startY: number; winW: number; winH: number } | null>(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);

  // 注册/注销 iframe
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    
    const appName = APP_ID_TO_NAME[win.appId] || `app-${win.appId}`;
    
    const handleLoad = () => {
      setIframeLoaded(true);
      registerIframeApp(win.appId, appName, iframe);
    };
    
    iframe.addEventListener('load', handleLoad);
    
    return () => {
      iframe.removeEventListener('load', handleLoad);
      unregisterIframeApp(win.appId);
    };
  }, [win.appId]);

  const handleResizeMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      focusWindow(win.appId);
      resizeRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        winW: win.width,
        winH: win.height,
      };

      const handleMouseMove = (ev: MouseEvent) => {
        if (!resizeRef.current) return;
        const dx = ev.clientX - resizeRef.current.startX;
        const dy = ev.clientY - resizeRef.current.startY;
        resizeWindow(win.appId, resizeRef.current.winW + dx, resizeRef.current.winH + dy);
      };

      const handleMouseUp = () => {
        resizeRef.current = null;
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [win.appId, win.width, win.height],
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      focusWindow(win.appId);
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        winX: win.x,
        winY: win.y,
      };

      const handleMouseMove = (ev: MouseEvent) => {
        if (!dragRef.current) return;
        const dx = ev.clientX - dragRef.current.startX;
        const dy = ev.clientY - dragRef.current.startY;
        moveWindow(win.appId, dragRef.current.winX + dx, dragRef.current.winY + dy);
      };

      const handleMouseUp = () => {
        dragRef.current = null;
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [win.appId, win.x, win.y],
  );

  if (win.minimized) return null;

  // 构建 iframe URL
  const appName = APP_ID_TO_NAME[win.appId] || `app-${win.appId}`;
  const iframeSrc = `/assets/iframe-app.html?appId=${win.appId}&appName=${appName}`;

  return (
    <div
      className={styles.window}
      data-testid={`app-window-${win.appId}`}
      style={{
        left: win.x,
        top: win.y,
        width: win.width,
        height: win.height,
        zIndex: win.zIndex,
      }}
      onMouseDown={() => focusWindow(win.appId)}
    >
      <div className={styles.titleBar} onMouseDown={handleMouseDown}>
        <span className={styles.title}>{win.title}</span>
        <div className={styles.actions}>
          <button
            className={styles.actionBtn}
            onClick={() => minimizeWindow(win.appId)}
            title="Minimize"
          >
            <Minus size={12} />
          </button>
          <button
            className={`${styles.actionBtn} ${styles.closeBtn}`}
            onClick={() => {
              closeWindow(win.appId);
              reportUserOsAction('CLOSE_APP', { app_id: String(win.appId) });
            }}
            title="Close"
            data-testid={`window-close-${win.appId}`}
          >
            <X size={12} />
          </button>
        </div>
      </div>
      <div className={styles.content}>
        <div className={styles.contentInner}>
          {!iframeLoaded && <div className={styles.loading}>Loading...</div>}
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            className={styles.iframe}
            title={getAppDisplayName(win.appId)}
            sandbox="allow-scripts allow-same-origin allow-forms"
          />
        </div>
      </div>
      <div className={styles.resizeHandle} onMouseDown={handleResizeMouseDown} />
    </div>
  );
};

export default AppWindow;
