import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as api from '../lib/apiClient';
import styles from './Login.module.scss';

export default function Login() {
  const [isLogin, setIsLogin] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  
  const navigate = useNavigate();
  
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    
    try {
      if (isLogin) {
        await api.login(username, password);
      } else {
        await api.register(username, password, nickname || undefined);
      }
      navigate('/home');
    } catch (err: any) {
      setError(err.message || 'Operation failed');
    } finally {
      setLoading(false);
    }
  };
  
  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1>{isLogin ? '登录 OpenRoom' : '注册账号'}</h1>
        
        {error && <div className={styles.error}>{error}</div>}
        
        <form onSubmit={handleSubmit}>
          <div className={styles.field}>
            <label>用户名</label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              minLength={3}
              maxLength={50}
            />
          </div>
          
          {!isLogin && (
            <div className={styles.field}>
              <label>昵称（可选）</label>
              <input
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                maxLength={50}
              />
            </div>
          )}
          
          <div className={styles.field}>
            <label>密码</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
            />
          </div>
          
          <button type="submit" disabled={loading}>
            {loading ? '...' : isLogin ? '登录' : '注册'}
          </button>
        </form>
        
        <div className={styles.switch}>
          {isLogin ? '还没有账号？' : '已有账号？'}
          <button type="button" onClick={() => setIsLogin(!isLogin)}>
            {isLogin ? '去注册' : '去登录'}
          </button>
        </div>
        
        <p className={styles.note}>
          登录后可使用云端同步和 AI 助手功能
        </p>
      </div>
    </div>
  );
}
