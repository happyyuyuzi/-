import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { openDB, type IDBPDatabase } from 'idb';
import { LocalNotifications } from '@capacitor/local-notifications';

type Msg = {
  id: string;
  from: 'me' | 'dafeiyu';
  kind: 'text' | 'image' | 'audio' | 'file';
  text?: string;
  dataUrl?: string;
  fileName?: string;
  mimeType?: string;
  proactive?: boolean;
  ts: number;
  status?: 'sending' | 'sent' | 'failed';
};

type Contact = { id: string; name: string; avatar: string };
type Wallpaper = { id: string; name: string; dataUrl: string; scope: 'main' | 'chat' | 'all' };
type Reminder = { id: string; text: string; at: number };

const WS_URL = 'ws://43.142.72.237:9000';
const AUTH_TOKEN = '3321535932zy';

const CONTACTS: Contact[] = [
  { id: 'dafeiyu', name: '大肥鱼游游', avatar: '🐟' },
];

let dbPromise: Promise<IDBPDatabase> | null = null;
function getDB() {
  if (!dbPromise) {
    dbPromise = openDB('jingxi-chat-v3', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('messages')) {
          db.createObjectStore('messages', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('wallpapers')) {
          db.createObjectStore('wallpapers', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('reminders')) {
          db.createObjectStore('reminders', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

export default function App() {
  const [page, setPage] = useState<'home' | 'chat' | 'settings' | 'wallpapers'>('home');
  const [activeContact] = useState<Contact>(CONTACTS[0]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [connected, setConnected] = useState(false);
  const [typing, setTyping] = useState(false);
  const [statusText, setStatusText] = useState('准备连接...');
  const [diag, setDiag] = useState<string[]>([]);
  const [showDiag, setShowDiag] = useState(false);
  const [wallpapers, setWallpapers] = useState<Wallpaper[]>([]);
  const [mainWallpaperId, setMainWallpaperId] = useState('');
  const [chatWallpaperId, setChatWallpaperId] = useState('');
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [notifyReady, setNotifyReady] = useState(false);
  const [proactivePaused, setProactivePaused] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(20);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const outboxRef = useRef<Msg[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const wallpaperFileRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);

  const pushDiag = (s: string) => {
    setDiag((prev) => [`${new Date().toLocaleTimeString()} ${s}`, ...prev].slice(0, 80));
  };

  useEffect(() => {
    const style = document.createElement('style');
    style.innerHTML = `
      @font-face {
        font-family: 'CuteFont';
        src: url('/fonts/cute.ttf') format('truetype');
      }
      * { font-family: 'CuteFont', sans-serif !important; }
    `;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);

  useEffect(() => {
    (async () => {
      const db = await getDB();
      const all = (await db.getAll('messages')) as Msg[];
      all.sort((a, b) => a.ts - b.ts);
      setMessages(all);
      setWallpapers((await db.getAll('wallpapers')) as Wallpaper[]);
      setReminders((await db.getAll('reminders')) as Reminder[]);
      const main = await db.get('settings', 'mainWallpaperId');
      const chat = await db.get('settings', 'chatWallpaperId');
      const paused = await db.get('settings', 'proactivePaused');
      const limit = await db.get('settings', 'dailyLimit');
      if (main?.value) setMainWallpaperId(main.value);
      if (chat?.value) setChatWallpaperId(chat.value);
      if (paused) setProactivePaused(!!paused.value);
      if (limit?.value) setDailyLimit(limit.value);
      ensureNotifications();
    })();
    connect();
    const timer = window.setInterval(checkReminders, 15000);
    return () => {
      window.clearInterval(timer);
      if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
      wsRef.current?.close();
    };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, typing]);

  async function ensureNotifications() {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        await LocalNotifications.requestPermissions();
      }
      const p2 = await LocalNotifications.checkPermissions();
      setNotifyReady(p2.display === 'granted');
    } catch (e) {
      pushDiag(`通知权限检查失败: ${String(e)}`);
    }
  }

  async function checkReminders() {
    const now = Date.now();
    const db = await getDB();
    const list = (await db.getAll('reminders')) as Reminder[];
    for (const r of list) {
      if (r.at <= now) {
        try {
          await LocalNotifications.schedule({
            notifications: [{ id: Math.floor(Math.random() * 1e9), title: '鲸喜提醒', body: r.text }],
          });
        } catch {}
        await db.delete('reminders', r.id);
      }
    }
    setReminders((await db.getAll('reminders')) as Reminder[]);
  }

  function connect() {
    setStatusText(`正在连接 ${WS_URL} ...`);
    try {
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        retryCountRef.current = 0;
        setStatusText('在线');
        ws.send(JSON.stringify({ token: AUTH_TOKEN }));
        flushOutbox();
      };
      ws.onmessage = async (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === 'message') {
            await acceptMsg({
              id: data.id || `${Date.now()}-${Math.random()}`,
              from: data.from === 'me' ? 'me' : 'dafeiyu',
              kind: data.image ? 'image' : 'text',
              text: data.text,
              dataUrl: data.image,
              proactive: !!data.proactive,
              ts: Date.now(),
              status: 'sent',
            });
          } else if (data.type === 'audio') {
            await acceptMsg({
              id: data.id || `${Date.now()}-${Math.random()}`,
              from: 'dafeiyu',
              kind: 'audio',
              dataUrl: `data:audio/mpeg;base64,${data.data}`,
              ts: Date.now(),
            });
          } else if (data.type === 'file') {
            await acceptMsg({
              id: data.id || `${Date.now()}-${Math.random()}`,
              from: data.from === 'me' ? 'me' : 'dafeiyu',
              kind: 'file',
              text: data.text,
              dataUrl: data.dataUrl,
              fileName: data.name,
              mimeType: data.mimeType,
              proactive: !!data.proactive,
              ts: Date.now(),
              status: 'sent',
            });
          } else if (data.type === 'reminder') {
            await addReminder(data.at, data.text);
          } else if (data.type === 'typing') {
            setTyping(true);
          }
        } catch (e) {
          pushDiag(`消息解析失败: ${String(e)}`);
        }
      };
      ws.onclose = (ev) => {
        setConnected(false);
        setStatusText(`断开 code=${ev.code}，重连中...`);
        if (ev.code === 4001) pushDiag('鉴权失败 4001');
        scheduleReconnect();
      };
      ws.onerror = () => {
        setConnected(false);
        pushDiag('WebSocket 错误');
        ws.close();
      };
    } catch (e) {
      pushDiag(`创建 WS 失败: ${String(e)}`);
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    const delay = [1000, 3000, 5000][Math.min(retryCountRef.current, 2)];
    retryCountRef.current++;
    if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
    reconnectRef.current = window.setTimeout(connect, delay);
  }

  async function acceptMsg(m: Msg) {
    setTyping(false);
    setMessages((prev) => {
      if (prev.some((x) => x.id === m.id)) return prev;
      return [...prev, m];
    });
    const db = await getDB();
    await db.put('messages', m);
  }

  async function flushOutbox() {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const queue = [...outboxRef.current];
    outboxRef.current = [];
    for (const m of queue) {
      if (m.kind === 'text') {
        wsRef.current.send(JSON.stringify({ type: 'user_message', text: m.text, id: m.id }));
      } else if (m.kind === 'image') {
        wsRef.current.send(JSON.stringify({ type: 'image', data: m.dataUrl, id: m.id }));
      } else if (m.kind === 'audio') {
        wsRef.current.send(JSON.stringify({ type: 'audio', data: m.dataUrl, id: m.id }));
      } else if (m.kind === 'file') {
        wsRef.current.send(JSON.stringify({
          type: 'file',
          data: m.dataUrl,
          name: m.fileName,
          mimeType: m.mimeType,
          id: m.id,
        }));
      }
      await acceptMsg({ ...m, status: 'sent' });
    }
  }

  async function sendText() {
    const text = input.trim();
    if (!text) return;
    const msg: Msg = {
      id: `${Date.now()}-${Math.random()}`,
      from: 'me',
      kind: 'text',
      text,
      ts: Date.now(),
      status: connected ? 'sent' : 'sending',
    };
    setInput('');
    await acceptMsg(msg);
    if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'user_message', text, id: msg.id }));
    } else {
      outboxRef.current.push(msg);
      setStatusText('离线，消息已暂存');
    }
  }

  async function sendImage(file: File) {
    if (file.size > 8 * 1024 * 1024) {
      alert('图片超过 8MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      const msg: Msg = {
        id: `${Date.now()}-${Math.random()}`,
        from: 'me',
        kind: 'image',
        dataUrl,
        ts: Date.now(),
        status: connected ? 'sent' : 'sending',
      };
      await acceptMsg(msg);
      if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'image', data: dataUrl, id: msg.id }));
      } else {
        outboxRef.current.push(msg);
      }
    };
    reader.readAsDataURL(file);
  }

  async function sendFile(file: File) {
    if (file.size > 30 * 1024 * 1024) {
      alert('文件超过 30MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      const msg: Msg = {
        id: `${Date.now()}-${Math.random()}`,
        from: 'me',
        kind: 'file',
        dataUrl,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        ts: Date.now(),
        status: connected ? 'sent' : 'sending',
      };
      await acceptMsg(msg);
      if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'file',
          data: dataUrl,
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          id: msg.id,
        }));
      } else {
        outboxRef.current.push(msg);
      }
    };
    reader.readAsDataURL(file);
  }

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunksRef.current = [];
      mr.ondataavailable = (e) => chunksRef.current.push(e.data);
      mr.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = reader.result as string;
          const msg: Msg = {
            id: `${Date.now()}-${Math.random()}`,
            from: 'me',
            kind: 'audio',
            dataUrl,
            ts: Date.now(),
            status: connected ? 'sent' : 'sending',
          };
          await acceptMsg(msg);
          if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'audio', data: dataUrl, id: msg.id }));
          } else {
            outboxRef.current.push(msg);
          }
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((t) => t.stop());
      };
      mr.start();
      mediaRecorderRef.current = mr;
      setRecording(true);
    } catch (e) {
      alert('麦克风权限被拒绝或设备不支持');
    }
  }

  function stopRecording() {
    mediaRecorderRef.current?.stop();
    setRecording(false);
  }

  async function addReminder(at: number, text: string) {
    const r: Reminder = { id: `${Date.now()}-${Math.random()}`, at, text };
    const db = await getDB();
    await db.put('reminders', r);
    setReminders((prev) => [...prev, r]);
  }

  async function uploadWallpaper(file: File, scope: 'main' | 'chat' | 'all') {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      const id = `wp_${Date.now()}`;
      const wp: Wallpaper = { id, name: file.name, dataUrl, scope };
      const db = await getDB();
      await db.put('wallpapers', wp);
      setWallpapers((prev) => [...prev, wp]);
      if (scope === 'main' || scope === 'all') {
        setMainWallpaperId(id);
        await db.put('settings', { key: 'mainWallpaperId', value: id });
      }
      if (scope === 'chat' || scope === 'all') {
        setChatWallpaperId(id);
        await db.put('settings', { key: 'chatWallpaperId', value: id });
      }
    };
    reader.readAsDataURL(file);
  }

  async function applyWallpaper(id: string, scope: 'main' | 'chat' | 'all') {
    const db = await getDB();
    if (scope === 'main' || scope === 'all') {
      setMainWallpaperId(id);
      await db.put('settings', { key: 'mainWallpaperId', value: id });
    }
    if (scope === 'chat' || scope === 'all') {
      setChatWallpaperId(id);
      await db.put('settings', { key: 'chatWallpaperId', value: id });
    }
  }

  async function togglePause() {
    const next = !proactivePaused;
    setProactivePaused(next);
    const db = await getDB();
    await db.put('settings', { key: 'proactivePaused', value: next });
    wsRef.current?.send(JSON.stringify({ type: 'set_pause', paused: next }));
  }

  const mainBg = useMemo(
    () => wallpapers.find((w) => w.id === mainWallpaperId)?.dataUrl,
    [wallpapers, mainWallpaperId]
  );
  const chatBg = useMemo(
    () => wallpapers.find((w) => w.id === chatWallpaperId)?.dataUrl,
    [wallpapers, chatWallpaperId]
  );

  if (page === 'home') {
    return (
      <div style={{ minHeight: '100vh', background: mainBg ? `url(${mainBg}) center/cover` : '#121212', color: '#fff', padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <h2>鲸喜 · 联系人</h2>
          <button onClick={() => setPage('settings')} style={btnStyle}>设置</button>
        </div>
        {CONTACTS.map((c) => (
          <div key={c.id} onClick={() => setPage('chat')} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 14, marginBottom: 10, borderRadius: 14, background: 'rgba(0,0,0,0.45)' }}>
            <div style={{ fontSize: 28 }}>{c.avatar}</div>
            <div>{c.name}</div>
          </div>
        ))}
        <div style={{ marginTop: 16, fontSize: 12, opacity: 0.7 }}>
          状态：{connected ? '在线' : '离线'} · 提醒数：{reminders.length}
        </div>
      </div>
    );
  }

  if (page === 'settings') {
    return (
      <div style={{ minHeight: '100vh', background: '#121212', color: '#fff', padding: 16 }}>
        <button onClick={() => setPage('home')} style={btnStyle}>返回</button>
        <h2>设置</h2>
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button onClick={() => setPage('wallpapers')} style={btnStyle}>壁纸总览</button>
          <button onClick={ensureNotifications} style={btnStyle}>请求通知权限（当前：{notifyReady ? '已允许' : '未允许'}）</button>
          <button onClick={togglePause} style={btnStyle}>{proactivePaused ? '恢复主动操作' : '暂停主动消息/操作'}</button>
          <label>
            每日花费限额：
            <input type="number" value={dailyLimit} onChange={(e) => setDailyLimit(Number(e.target.value))} style={{ width: 80, marginLeft: 8 }} />
          </label>
          <button onClick={() => setShowDiag(!showDiag)} style={btnStyle}>诊断日志</button>
          {showDiag && (
            <pre style={{ background: '#222', padding: 8, maxHeight: 200, overflow: 'auto', fontSize: 11 }}>
              {diag.join('\n')}
            </pre>
          )}
          <div style={{ fontSize: 12, opacity: 0.7 }}>
            提醒：到点由系统通知，需允许通知和精准闹钟；无障碍操作需在系统设置里手动开启。
          </div>
        </div>
      </div>
    );
  }

  if (page === 'wallpapers') {
    return (
      <div style={{ minHeight: '100vh', background: '#121212', color: '#fff', padding: 16 }}>
        <button onClick={() => setPage('settings')} style={btnStyle}>返回设置</button>
        <h2>壁纸总览</h2>
        <button onClick={() => wallpaperFileRef.current?.click()} style={btnStyle}>上传壁纸</button>
        <input ref={wallpaperFileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadWallpaper(f, 'all'); e.target.value = ''; }} />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 16 }}>
          {wallpapers.map((w) => (
            <div key={w.id} style={{ border: '1px solid #444', borderRadius: 12, padding: 8 }}>
              <img src={w.dataUrl} alt={w.name} style={{ width: '100%', height: 100, objectFit: 'cover', borderRadius: 8 }} />
              <div style={{ fontSize: 12 }}>{w.name}</div>
              <button onClick={() => applyWallpaper(w.id, 'main')} style={smallBtn}>主界面</button>
              <button onClick={() => applyWallpaper(w.id, 'chat')} style={smallBtn}>聊天</button>
              <button onClick={() => applyWallpaper(w.id, 'all')} style={smallBtn}>全部</button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: chatBg ? `url(${chatBg}) center/cover` : '#121212', color: '#fff' }}>
      <header style={{ padding: 12, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', gap: 8 }}>
        <button onClick={() => setPage('home')} style={btnStyle}>返回</button>
        <strong>{activeContact.name}</strong>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: connected ? '#4caf50' : '#f44336' }} />
        <span style={{ fontSize: 12, opacity: 0.8 }}>{statusText}</span>
      </header>

      <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {messages.map((m) => (
          <div key={m.id} style={{ display: 'flex', justifyContent: m.from === 'me' ? 'flex-end' : 'flex-start', marginBottom: 8 }}>
            <div style={{ maxWidth: '72%', padding: '10px 14px', borderRadius: 16, background: m.from === 'me' ? '#1976d2' : (m.proactive ? '#7b1fa2' : 'rgba(0,0,0,0.6)'), textAlign: 'left' }}>
              {m.proactive && <div style={{ fontSize: 10, opacity: 0.8 }}>主动消息</div>}
              {m.kind === 'text' && <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>}
              {m.kind === 'image' && m.dataUrl && (
                <img src={m.dataUrl} alt="img" style={{ maxWidth: '55vw', maxHeight: '40vh', borderRadius: 8, objectFit: 'contain' }} />
              )}
              {m.kind === 'audio' && m.dataUrl && (
                <audio controls src={m.dataUrl} style={{ maxWidth: '100%' }} />
              )}
              {m.kind === 'file' && m.dataUrl && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {m.mimeType?.startsWith('video/') && (
                    <video controls src={m.dataUrl} style={{ maxWidth: '55vw', maxHeight: '40vh', borderRadius: 8 }} />
                  )}
                  {m.mimeType?.startsWith('audio/') && (
                    <audio controls src={m.dataUrl} style={{ maxWidth: '100%' }} />
                  )}
                  <a
                    href={m.dataUrl}
                    download={m.fileName || 'file'}
                    style={{ color: '#90caf9', fontSize: 12, textDecoration: 'underline', textAlign: 'left' }}
                  >
                    📎 {m.fileName || '文件'}（点击下载）
                  </a>
                </div>
              )}
            </div>
          </div>
        ))}
        {typing && <div style={{ display: 'flex', justifyContent: 'flex-start' }}><div style={{ padding: '10px 14px', borderRadius: 16, background: 'rgba(0,0,0,0.6)' }}>...</div></div>}
      </div>

      <div style={{ padding: 8, background: 'rgba(0,0,0,0.55)', display: 'flex', gap: 8, alignItems: 'center' }}>
        <button onClick={() => imageRef.current?.click()} style={btnStyle}>图</button>
        <input
          ref={imageRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) sendImage(f);
            e.target.value = '';
          }}
        />
        <button onClick={() => fileRef.current?.click()} style={btnStyle}>文件</button>
        <input
          ref={fileRef}
          type="file"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) sendFile(f);
            e.target.value = '';
          }}
        />
        <button onClick={recording ? stopRecording : startRecording} style={btnStyle}>{recording ? '停' : '麦'}</button>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && sendText()}
          placeholder={connected ? '说点什么...' : '离线暂存...'}
          style={{ flex: 1, padding: '10px 14px', borderRadius: 24, border: '1px solid #444', background: 'rgba(255,255,255,0.1)', color: '#fff', outline: 'none', textAlign: 'left' }}
        />
        <button onClick={sendText} style={btnStyle}>发送</button>
      </div>
    </div>
  );
}

const btnStyle: CSSProperties = { padding: '8px 12px', borderRadius: 18, border: 'none', background: '#1976d2', color: '#fff', fontWeight: 'bold' };
const smallBtn: CSSProperties = { padding: '4px 8px', borderRadius: 10, border: 'none', background: '#444', color: '#fff', fontSize: 11, marginRight: 4, marginTop: 4 };