import { useEffect, useRef, useState } from 'react';
import { openDB, type IDBPDatabase } from 'idb';

type Msg = {
  id: number;
  from: 'me' | 'dafeiyu';
  kind: 'text' | 'image' | 'audio';
  text?: string;
  dataUrl?: string;
  proactive?: boolean;
  ts: number;
};

const WS_URL = 'ws://43.142.72.237:9000';
const AUTH_TOKEN = '3321535932zy';

let dbPromise: Promise<IDBPDatabase> | null = null;
function getDB() {
  if (!dbPromise) {
    dbPromise = openDB('dafeiyu-chat', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('messages')) {
          db.createObjectStore('messages', { keyPath: 'id', autoIncrement: true });
        }
      },
    });
  }
  return dbPromise;
}

export default function App() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [connected, setConnected] = useState(false);
  const [typing, setTyping] = useState(false);
  const [statusText, setStatusText] = useState('准备连接...');
  const [lastError, setLastError] = useState('');
  const [showDiag, setShowDiag] = useState(true);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const db = await getDB();
        const all = (await db.getAll('messages')) as Msg[];
        all.sort((a, b) => a.ts - b.ts);
        setMessages(all);
      } catch (e) {
        console.error('DB load failed', e);
      }
    })();
    connect();
    return () => {
      if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
      wsRef.current?.close();
    };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, typing]);

  function setErr(msg: string) {
    setLastError(msg);
    console.error(msg);
  }

  function connect() {
    setStatusText(`正在连接 ${WS_URL} ...`);
    try {
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        setStatusText('WebSocket 已打开，正在鉴权...');
        setLastError('');
        ws.send(JSON.stringify({ token: AUTH_TOKEN }));
        setStatusText('鉴权消息已发送，等待服务端响应...');
      };

      ws.onmessage = async (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === 'message') {
            const msg: Msg = {
              id: Date.now() + Math.random(),
              from: data.from === 'me' ? 'me' : 'dafeiyu',
              kind: data.image ? 'image' : 'text',
              text: data.text,
              dataUrl: data.image,
              proactive: !!data.proactive,
              ts: Date.now(),
            };
            setTyping(false);
            setStatusText('在线');
            setMessages((prev) => [...prev, msg]);
            const db = await getDB();
            await db.add('messages', msg);
          } else if (data.type === 'audio') {
            const msg: Msg = {
              id: Date.now() + Math.random(),
              from: 'dafeiyu',
              kind: 'audio',
              dataUrl: `data:audio/mpeg;base64,${data.data}`,
              ts: Date.now(),
            };
            setTyping(false);
            setStatusText('在线');
            setMessages((prev) => [...prev, msg]);
            const db = await getDB();
            await db.add('messages', msg);
          } else if (data.type === 'typing') {
            setTyping(true);
            setStatusText('大肥鱼正在输入...');
          }
        } catch (e) {
          setErr(`消息解析失败: ${String(e)}`);
        }
      };

      ws.onclose = (ev) => {
        setConnected(false);
        setStatusText(`连接已关闭 (code=${ev.code}, reason=${ev.reason || '无'})`);
        if (ev.code === 4001) {
          setErr('鉴权失败：token 不匹配，或服务端拒绝了连接');
        } else if (ev.code !== 1000) {
          setErr(`WebSocket 关闭 code=${ev.code}`);
        }
        scheduleReconnect();
      };

      ws.onerror = (e) => {
        setConnected(false);
        setErr('WebSocket 连接错误：可能明文 ws 被拦截、服务器不可达、或地址错误');
        console.error('WS error', e);
        ws.close();
      };
    } catch (e) {
      setConnected(false);
      setErr(`创建 WebSocket 失败: ${String(e)}`);
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    setConnected(false);
    if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
    reconnectRef.current = window.setTimeout(() => {
      setStatusText('重连中...');
      connect();
    }, 3000);
  }

  async function persistAndAdd(msg: Msg) {
    setMessages((prev) => [...prev, msg]);
    const db = await getDB();
    await db.add('messages', msg);
  }

  async function sendText() {
    const text = input.trim();
    if (!text || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setErr('不能发送：WebSocket 未连接');
      return;
    }
    wsRef.current.send(JSON.stringify({ type: 'user_message', text }));
    await persistAndAdd({
      id: Date.now() + Math.random(),
      from: 'me',
      kind: 'text',
      text,
      ts: Date.now(),
    });
    setInput('');
  }

  async function sendImage(file: File) {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setErr('不能发图：WebSocket 未连接');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      wsRef.current!.send(JSON.stringify({ type: 'image', data: dataUrl }));
      await persistAndAdd({
        id: Date.now() + Math.random(),
        from: 'me',
        kind: 'image',
        dataUrl,
        ts: Date.now(),
      });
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
          wsRef.current?.send(JSON.stringify({ type: 'audio', data: dataUrl }));
          await persistAndAdd({
            id: Date.now() + Math.random(),
            from: 'me',
            kind: 'audio',
            dataUrl,
            ts: Date.now(),
          });
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((t) => t.stop());
      };
      mr.start();
      mediaRecorderRef.current = mr;
      setRecording(true);
    } catch (e) {
      setErr(`麦克风失败: ${String(e)}`);
      alert('麦克风权限被拒绝或设备不支持');
    }
  }

  function stopRecording() {
    mediaRecorderRef.current?.stop();
    setRecording(false);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: '#121212', color: '#fff' }}>
      <header style={{ padding: 12, background: '#1f1f1f', display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong>大肥鱼</strong>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: connected ? '#4caf50' : '#f44336' }} />
        <span style={{ fontSize: 12, opacity: 0.8 }}>{statusText}</span>
      </header>

      {showDiag && (
        <div style={{ background: '#332b00', color: '#ffd54f', padding: '6px 12px', fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>{lastError || `诊断：${WS_URL} | token=${AUTH_TOKEN.slice(0, 4)}...`}</span>
          <button onClick={() => setShowDiag(false)} style={{ background: 'transparent', border: 'none', color: '#ffd54f' }}>
            隐藏
          </button>
        </div>
      )}

      <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {messages.map((m) => (
          <div key={m.id} style={{ display: 'flex', justifyContent: m.from === 'me' ? 'flex-end' : 'flex-start', marginBottom: 8 }}>
            <div style={{
              maxWidth: '75%',
              padding: '10px 14px',
              borderRadius: 16,
              background: m.from === 'me' ? '#1976d2' : (m.proactive ? '#7b1fa2' : '#333'),
            }}>
              {m.proactive && <div style={{ fontSize: 10, opacity: 0.8, marginBottom: 4 }}>主动消息</div>}
              {m.kind === 'text' && <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>}
              {m.kind === 'image' && m.dataUrl && (
                <img src={m.dataUrl} alt="img" style={{ maxWidth: '100%', borderRadius: 8 }} />
              )}
              {m.kind === 'audio' && m.dataUrl && (
                <audio controls src={m.dataUrl} style={{ maxWidth: '100%' }} />
              )}
            </div>
          </div>
        ))}
        {typing && (
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <div style={{ padding: '10px 14px', borderRadius: 16, background: '#333' }}>...</div>
          </div>
        )}
      </div>

      <div style={{ padding: 8, background: '#1f1f1f', display: 'flex', gap: 8, alignItems: 'center' }}>
        <button onClick={() => fileRef.current?.click()} style={btnStyle}>图</button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) sendImage(f);
            e.target.value = '';
          }}
        />
        <button onClick={recording ? stopRecording : startRecording} style={btnStyle}>
          {recording ? '停' : '麦'}
        </button>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && sendText()}
          placeholder={connected ? '说点什么...' : '连接中...'}
          disabled={!connected}
          style={{ flex: 1, padding: '10px 14px', borderRadius: 24, border: '1px solid #444', background: '#2a2a2a', color: '#fff', outline: 'none' }}
        />
        <button onClick={sendText} disabled={!connected} style={btnStyle}>发送</button>
      </div>
    </div>
  );
}

const btnStyle: React.CSSProperties = {
  padding: '10px 14px',
  borderRadius: 20,
  border: 'none',
  background: '#1976d2',
  color: '#fff',
  fontWeight: 'bold',
};