import { useEffect, useRef, useState } from 'react';
import { openDB, type IDBPDatabase } from 'idb';

type Msg = {
  id: number;
  from: 'me' | 'dafeiyu';
  text: string;
  proactive?: boolean;
  ts: number;
};

const WS_URL = 'ws://192.168.100.63:9000';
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
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    (async () => {
      const db = await getDB();
      const all = (await db.getAll('messages')) as Msg[];
      all.sort((a, b) => a.ts - b.ts);
      setMessages(all);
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

  function connect() {
    try {
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        ws.send(JSON.stringify({ token: AUTH_TOKEN }));
      };

      ws.onmessage = async (ev) => {
        const data = JSON.parse(ev.data);
        if (data.type === 'message') {
          const msg: Msg = {
            id: Date.now() + Math.random(),
            from: data.from === 'me' ? 'me' : 'dafeiyu',
            text: data.text,
            proactive: !!data.proactive,
            ts: Date.now(),
          };
          setTyping(false);
          setMessages((prev) => [...prev, msg]);
          const db = await getDB();
          await db.add('messages', msg);
        } else if (data.type === 'typing') {
          setTyping(true);
        }
      };

      ws.onclose = () => scheduleReconnect();
      ws.onerror = () => {
        setConnected(false);
        ws.close();
      };
    } catch {
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    setConnected(false);
    if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
    reconnectRef.current = window.setTimeout(connect, 3000);
  }

  async function send() {
    const text = input.trim();
    if (!text || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'user_message', text }));
    const msg: Msg = {
      id: Date.now() + Math.random(),
      from: 'me',
      text,
      ts: Date.now(),
    };
    setMessages((prev) => [...prev, msg]);
    const db = await getDB();
    await db.add('messages', msg);
    setInput('');
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: '#121212', color: '#fff' }}>
      <header style={{ padding: 12, background: '#1f1f1f', display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong>大肥鱼</strong>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: connected ? '#4caf50' : '#f44336' }} />
      </header>

      <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {messages.map((m) => (
          <div key={m.id} style={{ display: 'flex', justifyContent: m.from === 'me' ? 'flex-end' : 'flex-start', marginBottom: 8 }}>
            <div style={{
              maxWidth: '75%',
              padding: '10px 14px',
              borderRadius: 16,
              background: m.from === 'me' ? '#1976d2' : (m.proactive ? '#7b1fa2' : '#333'),
              whiteSpace: 'pre-wrap',
            }}>
              {m.proactive && (
                <div style={{ fontSize: 10, opacity: 0.8, marginBottom: 4 }}>主动消息</div>
              )}
              {m.text}
            </div>
          </div>
        ))}
        {typing && (
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <div style={{ padding: '10px 14px', borderRadius: 16, background: '#333' }}>...</div>
          </div>
        )}
      </div>

      <div style={{ padding: 8, background: '#1f1f1f', display: 'flex', gap: 8 }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          placeholder={connected ? '说点什么...' : '连接中...'}
          disabled={!connected}
          style={{ flex: 1, padding: '10px 14px', borderRadius: 24, border: '1px solid #444', background: '#2a2a2a', color: '#fff', outline: 'none' }}
        />
        <button
          onClick={send}
          disabled={!connected}
          style={{ padding: '0 18px', borderRadius: 24, border: 'none', background: '#1976d2', color: '#fff', fontWeight: 'bold' }}
        >
          发送
        </button>
      </div>
    </div>
  );
}