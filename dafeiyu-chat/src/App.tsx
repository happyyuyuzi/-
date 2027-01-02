import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { openDB, type IDBPDatabase } from 'idb';
import { registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import iconImage from './assets/icon-image.png';
import iconFile from './assets/icon-file.png';
import iconMic from './assets/icon-mic.png';
import './App.css';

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
  quote?: { from: 'me' | 'dafeiyu'; name: string; text: string; kind?: string };
};

type Contact = { id: string; name: string; avatar: string };
type Wallpaper = { id: string; name: string; dataUrl: string; scope: 'main' | 'chat' | 'all' };
type Reminder = { id: string; text: string; at: number; title?: string };
type BubbleTheme = 'default' | 'cat';
type CropDraft = {
  url: string;
  name: string;
  imgW: number;
  imgH: number;
  frameW: number;
  frameH: number;
  scale: number;
  minScale: number;
  maxScale: number;
  x: number;
  y: number;
  scope: 'main' | 'chat' | 'all';
};

type PhoneControlApi = {
  isEnabled: () => Promise<{ enabled: boolean }>;
  openSettings: () => Promise<void>;
  execute: (opts: { action: string; args: string }) => Promise<{ ok: boolean; data?: string }>;
  getRecentMessages?: () => Promise<{ messages: Array<Record<string, any>> }>;
  saveDataUrl?: (opts: { dataUrl: string; filename: string; isImage?: boolean }) => Promise<{ ok: boolean; path?: string; error?: string }>;
};

const PhoneControl = registerPlugin<PhoneControlApi>('PhoneControl');

const WS_URL = 'ws://43.142.72.237:9000';
const AUTH_TOKEN = '3321535932zy';

const MY_AVATAR = '/user-avatar.svg';
const CONTACTS: Contact[] = [
  { id: 'dafeiyu', name: '游游', avatar: '/avatar-yuyou.png' },
];
type Profile = { myName: string; myAvatar: string; contactName: string; contactAvatar: string };
const DEFAULT_PROFILE: Profile = {
  myName: '爸爸',
  myAvatar: MY_AVATAR,
  contactName: CONTACTS[0].name,
  contactAvatar: CONTACTS[0].avatar,
};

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

function fmtTime(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function clampOffset(d: CropDraft, x: number, y: number) {
  const dispW = d.imgW * d.scale;
  const dispH = d.imgH * d.scale;
  const minX = Math.min(0, d.frameW - dispW);
  const minY = Math.min(0, d.frameH - dispH);
  return {
    x: Math.max(minX, Math.min(0, x)),
    y: Math.max(minY, Math.min(0, y)),
  };
}

export default function App() {
  const [page, setPage] = useState<'home' | 'chat' | 'settings' | 'wallpapers' | 'mine'>('home');
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [quoteMsg, setQuoteMsg] = useState<Msg | null>(null);
  const [actionMsg, setActionMsg] = useState<Msg | null>(null);
  const [viewImg, setViewImg] = useState<Msg | null>(null);
  const [toast, setToast] = useState('');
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
  const [phoneEnabled, setPhoneEnabled] = useState<boolean | null>(null);
  const [crop, setCrop] = useState<CropDraft | null>(null);
  const [recording, setRecording] = useState(false);
  const [pendingImage, setPendingImage] = useState('');
  const [bubbleTheme, setBubbleTheme] = useState<BubbleTheme>('default');
  const [videoCall, setVideoCall] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [callStatus, setCallStatus] = useState<'connecting' | 'live' | 'listening' | 'thinking' | 'speaking'>('connecting');
  const [callText, setCallText] = useState('');
  const [callTalking, setCallTalking] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const outboxRef = useRef<Msg[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const avatarRef = useRef<HTMLInputElement>(null);
  const contactAvatarRef = useRef<HTMLInputElement>(null);
  const lpTimerRef = useRef<number | null>(null);
  const lpStartRef = useRef<{ x: number; y: number } | null>(null);
  const lpFiredRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const wallpaperFileRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const callFrameTimerRef = useRef<number | null>(null);
  const callRecorderRef = useRef<MediaRecorder | null>(null);
  const callChunksRef = useRef<Blob[]>([]);
  const callMicStreamRef = useRef<MediaStream | null>(null);
  const callHoldRef = useRef(false);
  const callAudioRef = useRef<HTMLAudioElement | null>(null);
  const videoCaptureRef = useRef<HTMLInputElement>(null);
  const cropImgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  const pushDiag = (s: string) => {
    setDiag((prev) => [`${new Date().toLocaleTimeString()} ${s}`, ...prev].slice(0, 80));
  };

  function showToast(t: string) {
    setToast(t);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 1800);
  }

  function quotePreview(m: Msg) {
    if (m.kind === 'text') return (m.text || '').slice(0, 80);
    if (m.kind === 'image') return ('[图片]' + (m.text ? ' ' + m.text.slice(0, 40) : '')).trim();
    if (m.kind === 'audio') return '[语音]';
    return `[文件] ${m.fileName || ''}`.trim();
  }

  function buildQuote() {
    if (!quoteMsg) return undefined;
    return {
      from: quoteMsg.from,
      name: quoteMsg.from === 'me' ? profile.myName : profile.contactName,
      text: quotePreview(quoteMsg),
      kind: quoteMsg.kind,
    };
  }

  function startLP(e: ReactPointerEvent<HTMLDivElement>, m: Msg) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    lpFiredRef.current = false;
    lpStartRef.current = { x: e.clientX, y: e.clientY };
    if (lpTimerRef.current) window.clearTimeout(lpTimerRef.current);
    lpTimerRef.current = window.setTimeout(() => {
      lpFiredRef.current = true;
      setActionMsg(m);
      try { navigator.vibrate?.(12); } catch {}
    }, 480);
  }

  function moveLP(e: ReactPointerEvent<HTMLDivElement>) {
    const s = lpStartRef.current;
    if (!s) return;
    if (Math.abs(e.clientX - s.x) > 8 || Math.abs(e.clientY - s.y) > 8) cancelLP();
  }

  function cancelLP() {
    if (lpTimerRef.current) {
      window.clearTimeout(lpTimerRef.current);
      lpTimerRef.current = null;
    }
  }

  async function copyMsg(m: Msg) {
    const t = m.kind === 'text' ? (m.text || '') : quotePreview(m);
    try {
      await navigator.clipboard.writeText(t);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = t;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }
    setActionMsg(null);
    showToast('已复制');
  }

  async function saveMedia(m: Msg) {
    if (!m.dataUrl) return;
    const isImage = m.kind === 'image';
    const filename = m.fileName || (isImage ? `yuyou-${Date.now()}.png` : `jingxi-${Date.now()}`);
    try {
      const r = await PhoneControl.saveDataUrl?.({ dataUrl: m.dataUrl, filename, isImage });
      if (r?.ok === false) throw new Error(r.error || '保存失败');
      showToast(isImage ? '图片已保存' : '文件已保存');
    } catch {
      const a = document.createElement('a');
      a.href = m.dataUrl;
      a.download = filename;
      a.click();
      showToast('已开始下载');
    }
    setActionMsg(null);
  }

  async function setAvatarFromFile(file: File, field: 'myAvatar' | 'contactAvatar') {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 256;
        const cv = document.createElement('canvas');
        cv.width = size;
        cv.height = size;
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        ctx.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
        const dataUrl = cv.toDataURL('image/jpeg', 0.9);
        setProfile((prev) => {
          const next = { ...prev, [field]: dataUrl };
          void (async () => {
            const db = await getDB();
            await db.put('settings', { key: 'profile', value: next });
          })();
          return next;
        });
        showToast('头像换好啦');
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  async function saveProfile() {
    const db = await getDB();
    await db.put('settings', { key: 'profile', value: profile });
    showToast('资料保存好啦');
  }

  useEffect(() => {
    const setH = () => {
      const h = window.visualViewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty('--app-h', `${h}px`);
    };
    setH();
    window.addEventListener('resize', setH);
    window.visualViewport?.addEventListener('resize', setH);
    return () => {
      window.removeEventListener('resize', setH);
      window.visualViewport?.removeEventListener('resize', setH);
    };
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
      const prof = await db.get('settings', 'profile');
      const bt = await db.get('settings', 'bubbleTheme');
      if (main?.value) setMainWallpaperId(main.value);
      if (chat?.value) setChatWallpaperId(chat.value);
      if (prof?.value) setProfile({ ...DEFAULT_PROFILE, ...prof.value });
      if (bt?.value === 'cat') setBubbleTheme('cat');
      ensureNotifications();
    })();
    connect();
    mergeNativeMessages();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        mergeNativeMessages();
        const w = wsRef.current;
        if (w && w.readyState === WebSocket.OPEN) {
          try { w.send(JSON.stringify({ type: 'sync_history' })); } catch {}
          flushOutbox();
          return;
        }
        if (w) {
          try { w.close(); } catch {}
        }
        wsRef.current = null;
        if (reconnectRef.current) { window.clearTimeout(reconnectRef.current); reconnectRef.current = null; }
        retryCountRef.current = 0;
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(checkReminders, 15000);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
      wsRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (page === 'settings') checkPhone();
  }, [page]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typing, page]);

  useEffect(() => {
    if (videoCall && videoReady && videoRef.current && videoStreamRef.current) {
      videoRef.current.srcObject = videoStreamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [videoCall, videoReady]);

  useEffect(() => {
    if (!videoCall || !videoReady) return;
    sendCallFrame();
    const timer = window.setInterval(() => sendCallFrame(), 1600);
    callFrameTimerRef.current = timer;
    return () => {
      window.clearInterval(timer);
      if (callFrameTimerRef.current === timer) callFrameTimerRef.current = null;
    };
  }, [videoCall, videoReady]);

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

  async function checkPhone() {
    try {
      const r = await PhoneControl.isEnabled();
      setPhoneEnabled(!!r?.enabled);
    } catch {
      setPhoneEnabled(null);
    }
  }

  async function openPhoneSettings() {
    try {
      await PhoneControl.openSettings();
    } catch (e) {
      pushDiag(`打开无障碍设置失败: ${String(e)}`);
    }
  }

  async function checkReminders() {
    const now = Date.now();
    const db = await getDB();
    const list = (await db.getAll('reminders')) as Reminder[];
    for (const r of list) {
      if (r.at <= now) {
        await db.delete('reminders', r.id);
      }
    }
    setReminders((await db.getAll('reminders')) as Reminder[]);
  }

  function connect() {
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) return;
    setStatusText(`正在连接...`);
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
          if (data.type === 'ping') {
            try {
              ws.send(JSON.stringify({ type: 'pong' }));
            } catch {}
            return;
          }
          if (data.type === 'message') {
            await acceptMsg({
              id: data.id || `${Date.now()}-${Math.random()}`,
              from: data.from === 'me' ? 'me' : 'dafeiyu',
              kind: data.image ? 'image' : 'text',
              text: data.text,
              dataUrl: data.image,
              proactive: !!data.proactive,
              ts: typeof data.ts === 'number' ? data.ts : Date.now(),
              status: 'sent',
            });
          } else if (data.type === 'audio') {
            await acceptMsg({
              id: data.id || `${Date.now()}-${Math.random()}`,
              from: 'dafeiyu',
              kind: 'audio',
              dataUrl: `data:audio/mpeg;base64,${data.data}`,
              ts: typeof data.ts === 'number' ? data.ts : Date.now(),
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
              ts: typeof data.ts === 'number' ? data.ts : Date.now(),
              status: 'sent',
            });
          } else if (data.type === 'reminder') {
            await addReminder(data.at, data.text, data.title);
          } else if (data.type === 'typing') {
            setTyping(true);
          } else if (data.type === 'call_status') {
            if (data.status === 'thinking') setCallStatus('thinking');
            else if (data.status === 'listening') setCallStatus('listening');
            else setCallStatus('live');
          } else if (data.type === 'call_reply') {
            setCallText(String(data.text || ''));
            setCallStatus('speaking');
          } else if (data.type === 'call_tts') {
            try {
              callAudioRef.current?.pause();
              const audio = new Audio('data:audio/mpeg;base64,' + data.data);
              callAudioRef.current = audio;
              audio.onplay = () => setCallStatus('speaking');
              audio.onended = () => setCallStatus((s) => (s === 'speaking' ? 'live' : s));
              audio.onerror = () => setCallStatus('live');
              audio.play().catch(() => {});
            } catch {}
          } else if (data.type === 'phone_action') {
            const sendReply = (payload: Record<string, unknown>) => {
              try {
                ws.send(JSON.stringify({ type: 'phone_result', ...payload }));
              } catch {}
            };
            try {
              const args = typeof data.args === 'string' ? data.args : JSON.stringify(data.args ?? {});
              const res = await PhoneControl.execute({ action: String(data.action || ''), args });
              sendReply({ id: data.id, ok: true, data: res?.data ?? '' });
            } catch (e) {
              sendReply({ id: data.id, ok: false, error: String(e) });
            }
          } else if (data.type === 'phone_status') {
            try {
              const st = await PhoneControl.isEnabled();
              ws.send(JSON.stringify({ type: 'phone_result', id: data.id, ok: true, data: JSON.stringify(st) }));
            } catch (e) {
              ws.send(JSON.stringify({ type: 'phone_result', id: data.id, ok: false, error: String(e) }));
            }
          }
        } catch (e) {
          pushDiag(`消息解析失败: ${String(e)}`);
        }
      };
      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return;
        setConnected(false);
        setStatusText(`断开了，重连中...`);
        if (ev.code === 4001) pushDiag('鉴权失败 4001');
        scheduleReconnect();
      };
      ws.onerror = () => {
        if (wsRef.current !== ws) return;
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
      return [...prev, m].sort((a, b) => a.ts - b.ts);
    });
    const db = await getDB();
    await db.put('messages', m);
  }

  async function mergeNativeMessages() {
    try {
      const res = await PhoneControl.getRecentMessages?.();
      const list = res?.messages ?? [];
      for (const d of list) {
        if (!d || !d.type) continue;
        if (d.type === 'message') {
          await acceptMsg({
            id: d.id || `native-${d.ts || Date.now()}-${Math.random()}`,
            from: d.from === 'me' ? 'me' : 'dafeiyu',
            kind: d.image ? 'image' : 'text',
            text: d.text,
            dataUrl: d.image,
            proactive: !!d.proactive,
            ts: typeof d.ts === 'number' ? d.ts : Date.now(),
            status: 'sent',
          });
        } else if (d.type === 'audio') {
          await acceptMsg({
            id: d.id || `native-${d.ts || Date.now()}-${Math.random()}`,
            from: 'dafeiyu',
            kind: 'audio',
            dataUrl: `data:audio/mpeg;base64,${d.data}`,
            ts: typeof d.ts === 'number' ? d.ts : Date.now(),
            status: 'sent',
          });
        } else if (d.type === 'file') {
          await acceptMsg({
            id: d.id || `native-${d.ts || Date.now()}-${Math.random()}`,
            from: d.from === 'me' ? 'me' : 'dafeiyu',
            kind: 'file',
            text: d.text,
            dataUrl: d.dataUrl,
            fileName: d.name,
            mimeType: d.mimeType,
            proactive: !!d.proactive,
            ts: typeof d.ts === 'number' ? d.ts : Date.now(),
            status: 'sent',
          });
        }
      }
    } catch {}
  }

  async function flushOutbox() {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const queue = [...outboxRef.current];
    outboxRef.current = [];
    for (const m of queue) {
      if (m.kind === 'text') {
        wsRef.current.send(JSON.stringify({ type: 'user_message', text: m.text, id: m.id, quote: m.quote }));
      } else if (m.kind === 'image') {
        wsRef.current.send(JSON.stringify({ type: 'image', data: m.dataUrl, text: m.text || '', id: m.id, quote: m.quote }));
      } else if (m.kind === 'audio') {
        wsRef.current.send(JSON.stringify({ type: 'audio', data: m.dataUrl, id: m.id, quote: m.quote }));
      } else if (m.kind === 'file') {
        wsRef.current.send(JSON.stringify({
          type: 'file',
          data: m.dataUrl,
          name: m.fileName,
          mimeType: m.mimeType,
          id: m.id,
          quote: m.quote,
        }));
      }
      await acceptMsg({ ...m, status: 'sent' });
    }
  }

  async function sendText() {
    const text = input.trim();
    const img = pendingImage;
    if (!text && !img) return;
    const quote = buildQuote();
    const msg: Msg = {
      id: `${Date.now()}-${Math.random()}`,
      from: 'me',
      kind: img ? 'image' : 'text',
      text: text || undefined,
      dataUrl: img || undefined,
      quote,
      ts: Date.now(),
      status: connected ? 'sent' : 'sending',
    };
    setInput('');
    setPendingImage('');
    setQuoteMsg(null);
    await acceptMsg(msg);
    if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
      if (img) {
        wsRef.current.send(JSON.stringify({ type: 'image', data: img, text, id: msg.id, quote }));
      } else {
        wsRef.current.send(JSON.stringify({ type: 'user_message', text, id: msg.id, quote }));
      }
    } else {
      outboxRef.current.push(msg);
      setStatusText('离线，消息已暂存');
    }
  }

  function pickImage(file: File) {
    if (file.size > 8 * 1024 * 1024) {
      alert('图片超过 8MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPendingImage(reader.result as string);
    reader.readAsDataURL(file);
  }

  async function changeBubbleTheme(t: BubbleTheme) {
    setBubbleTheme(t);
    const db = await getDB();
    await db.put('settings', { key: 'bubbleTheme', value: t });
  }

  async function openVideoCall() {
    setVideoCall(true);
    setVideoReady(false);
    setCallStatus('connecting');
    setCallText('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      videoStreamRef.current = stream;
      setVideoReady(true);
      setCallStatus('live');
    } catch (e) {
      pushDiag(`视频通话相机失败: ${String(e)}`);
    }
  }

  function closeVideoCall() {
    if (callFrameTimerRef.current) {
      window.clearInterval(callFrameTimerRef.current);
      callFrameTimerRef.current = null;
    }
    callHoldRef.current = false;
    try { callRecorderRef.current?.stop(); } catch {}
    callRecorderRef.current = null;
    callMicStreamRef.current?.getTracks().forEach((t) => t.stop());
    callMicStreamRef.current = null;
    try { callAudioRef.current?.pause(); } catch {}
    callAudioRef.current = null;
    videoStreamRef.current?.getTracks().forEach((t) => t.stop());
    videoStreamRef.current = null;
    setVideoCall(false);
    setVideoReady(false);
    setCallTalking(false);
    setCallStatus('connecting');
    setCallText('');
  }

  function sendCallFrame() {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const w = Math.min(640, v.videoWidth);
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = Math.round((w * v.videoHeight) / v.videoWidth);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, cv.width, cv.height);
    const dataUrl = cv.toDataURL('image/jpeg', 0.55);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'call_frame', data: dataUrl }));
    }
  }

  async function startCallTalk() {
    if (callHoldRef.current) return;
    callHoldRef.current = true;
    if (callRecorderRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      callMicStreamRef.current = stream;
      const mr = new MediaRecorder(stream);
      callChunksRef.current = [];
      mr.ondataavailable = (e) => { if (e.data && e.data.size) callChunksRef.current.push(e.data); };
      mr.onstop = async () => {
        const blob = new Blob(callChunksRef.current, { type: 'audio/webm' });
        stream.getTracks().forEach((t) => t.stop());
        if (callMicStreamRef.current === stream) callMicStreamRef.current = null;
        if (callRecorderRef.current === mr) callRecorderRef.current = null;
        setCallTalking(false);
        if (blob.size < 800) { setCallStatus('live'); return; }
        const reader = new FileReader();
        reader.onload = () => {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'call_audio', data: reader.result }));
            setCallStatus('thinking');
          }
        };
        reader.readAsDataURL(blob);
      };
      mr.start();
      callRecorderRef.current = mr;
      setCallTalking(true);
      setCallStatus('listening');
      if (!callHoldRef.current) {
        try { mr.stop(); } catch {}
      }
    } catch (e) {
      callHoldRef.current = false;
      pushDiag(`通话麦克风失败: ${String(e)}`);
      showToast('麦克风没打开');
    }
  }

  function stopCallTalk() {
    callHoldRef.current = false;
    try { callRecorderRef.current?.stop(); } catch {}
  }

  async function sendVideoFrame() {
    const v = videoRef.current;
    if (!v || !v.videoWidth) {
      showToast('相机还没准备好');
      return;
    }
    const cv = document.createElement('canvas');
    const w = Math.min(1024, v.videoWidth);
    cv.width = w;
    cv.height = Math.round((w * v.videoHeight) / v.videoWidth);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, cv.width, cv.height);
    const dataUrl = cv.toDataURL('image/jpeg', 0.85);
    const quote = buildQuote();
    const msg: Msg = {
      id: `${Date.now()}-${Math.random()}`,
      from: 'me',
      kind: 'image',
      dataUrl,
      text: '（视频通话）',
      quote,
      ts: Date.now(),
      status: connected ? 'sent' : 'sending',
    };
    setQuoteMsg(null);
    await acceptMsg(msg);
    if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'image', data: dataUrl, text: '（视频通话）', id: msg.id, quote }));
    } else {
      outboxRef.current.push(msg);
    }
    showToast('这张发给游游啦');
    closeVideoCall();
  }

  async function sendFile(file: File) {
    if (file.size > 30 * 1024 * 1024) {
      alert('文件超过 30MB');
      return;
    }
    const quote = buildQuote();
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
        quote,
        ts: Date.now(),
        status: connected ? 'sent' : 'sending',
      };
      setQuoteMsg(null);
      await acceptMsg(msg);
      if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'file',
          data: dataUrl,
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          id: msg.id,
          quote,
        }));
      } else {
        outboxRef.current.push(msg);
      }
    };
    reader.readAsDataURL(file);
  }

  async function startRecording() {
    const quote = buildQuote();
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
            quote,
            ts: Date.now(),
            status: connected ? 'sent' : 'sending',
          };
          setQuoteMsg(null);
          await acceptMsg(msg);
          if (connected && wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'audio', data: dataUrl, id: msg.id, quote }));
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

  async function addReminder(at: number, text: string, title?: string) {
    const r: Reminder = { id: `${Date.now()}-${Math.random()}`, at, text, title };
    const db = await getDB();
    await db.put('reminders', r);
    setReminders((prev) => [...prev, r]);
  }

  async function addWallpaper(dataUrl: string, name: string, scope: 'main' | 'chat' | 'all') {
    const id = `wp_${Date.now()}`;
    const wp: Wallpaper = { id, name, dataUrl, scope };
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

  function openCrop(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result as string;
      const img = new Image();
      img.onload = () => {
        const vw = window.visualViewport?.width ?? window.innerWidth;
        const vh = window.visualViewport?.height ?? window.innerHeight;
        const aspect = vw / vh || 0.5;
        let frameW = Math.min(250, window.innerWidth - 100);
        let frameH = Math.round(frameW / aspect);
        if (frameH > 330) {
          frameH = 330;
          frameW = Math.round(frameH * aspect);
        }
        const minScale = Math.max(frameW / img.naturalWidth, frameH / img.naturalHeight);
        cropImgRef.current = img;
        setCrop({
          url,
          name: file.name,
          imgW: img.naturalWidth,
          imgH: img.naturalHeight,
          frameW,
          frameH,
          scale: minScale,
          minScale,
          maxScale: minScale * 3,
          x: (frameW - img.naturalWidth * minScale) / 2,
          y: (frameH - img.naturalHeight * minScale) / 2,
          scope: 'all',
        });
      };
      img.src = url;
    };
    reader.readAsDataURL(file);
  }

  function onCropDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (!crop) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { px: e.clientX, py: e.clientY, x: crop.x, y: crop.y };
  }

  function onCropMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || !crop) return;
    const nx = d.x + (e.clientX - d.px);
    const ny = d.y + (e.clientY - d.py);
    const pos = clampOffset(crop, nx, ny);
    setCrop({ ...crop, ...pos });
  }

  function onCropUp() {
    dragRef.current = null;
  }

  function onCropScale(v: number) {
    if (!crop) return;
    const newScale = crop.minScale + (crop.maxScale - crop.minScale) * v;
    const cx = (crop.frameW / 2 - crop.x) / crop.scale;
    const cy = (crop.frameH / 2 - crop.y) / crop.scale;
    const nx = crop.frameW / 2 - cx * newScale;
    const ny = crop.frameH / 2 - cy * newScale;
    const pos = clampOffset({ ...crop, scale: newScale }, nx, ny);
    setCrop({ ...crop, scale: newScale, ...pos });
  }

  async function confirmCrop() {
    const d = crop;
    const img = cropImgRef.current;
    if (!d || !img) return;
    const outW = 1080;
    const outH = Math.round(outW * d.frameH / d.frameW);
    const cv = document.createElement('canvas');
    cv.width = outW;
    cv.height = outH;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const sx = -d.x / d.scale;
    const sy = -d.y / d.scale;
    const sw = d.frameW / d.scale;
    const sh = d.frameH / d.scale;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    const dataUrl = cv.toDataURL('image/jpeg', 0.92);
    setCrop(null);
    cropImgRef.current = null;
    await addWallpaper(dataUrl, d.name, d.scope);
  }

  const mainBg = useMemo(
    () => wallpapers.find((w) => w.id === mainWallpaperId)?.dataUrl,
    [wallpapers, mainWallpaperId]
  );
  const chatBg = useMemo(
    () => wallpapers.find((w) => w.id === chatWallpaperId)?.dataUrl,
    [wallpapers, chatWallpaperId]
  );

  const cropModal = crop ? (
    <div className="modal-mask">
      <div className="crop-panel">
        <div className="crop-title">选一下显示范围</div>
        <div className="crop-sub">拖动图片调整位置，滑杆缩放，框里的就是最终显示的样子</div>
        <div
          className="crop-frame"
          style={{ width: crop.frameW, height: crop.frameH }}
          onPointerDown={onCropDown}
          onPointerMove={onCropMove}
          onPointerUp={onCropUp}
          onPointerCancel={onCropUp}
        >
          <img
            src={crop.url}
            alt="crop"
            draggable={false}
            style={{
              width: crop.imgW * crop.scale,
              height: crop.imgH * crop.scale,
              transform: `translate(${crop.x}px, ${crop.y}px)`,
            }}
          />
        </div>
        <div className="slider-row">
          <span>小</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={(crop.scale - crop.minScale) / (crop.maxScale - crop.minScale)}
            onChange={(e) => onCropScale(Number(e.target.value))}
          />
          <span>大</span>
        </div>
        <div className="scope-row">
          {(['main', 'chat', 'all'] as const).map((s) => (
            <button
              key={s}
              className={`chip ${crop.scope === s ? 'on' : ''}`}
              onClick={() => setCrop({ ...crop, scope: s })}
            >
              {s === 'main' ? '主界面' : s === 'chat' ? '聊天' : '全部'}
            </button>
          ))}
        </div>
        <div className="crop-actions">
          <button
            className="btn ghost"
            onClick={() => {
              setCrop(null);
              cropImgRef.current = null;
            }}
          >
            取消
          </button>
          <button className="btn primary" onClick={confirmCrop}>
            就用这个
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const tabbar = (
    <nav className="tabbar">
      <button className={`tab-btn ${page === 'home' ? 'on' : ''}`} onClick={() => setPage('home')}>
        <span className="tab-icon">🏠</span>
        <span>主界面</span>
      </button>
      <button className={`tab-btn ${page === 'mine' ? 'on' : ''}`} onClick={() => setPage('mine')}>
        <span className="tab-icon">👤</span>
        <span>我的</span>
      </button>
    </nav>
  );

  return (
    <div className="app">
      {page === 'home' && (
        <div className="page home-page">
          {mainBg && <div className="home-bg" style={{ backgroundImage: `url(${mainBg})` }} />}
          <div className="page-scroll home-scroll">
            <div className="home-hero">
              <div className="hero-mark">鲸喜</div>
              <p>和游游的每一句，都是小小鲸喜</p>
            </div>

            <div className="contact-card" onClick={() => setPage('chat')}>
              <img className="avatar lg" src={profile.contactAvatar} alt={profile.contactName} />
              <div className="contact-main">
                <div className="contact-name">{profile.contactName}</div>
                <div className="contact-sub">
                  <span className={`status-dot ${connected ? 'on' : ''}`} />
                  {connected ? statusText : statusText}
                </div>
              </div>
              <div className="contact-arrow">›</div>
            </div>

            <div className="home-foot">
              在线：{connected ? '在' : '不在'} · 提醒：{reminders.length} 条
            </div>
          </div>
          {tabbar}
        </div>
      )}

      {page === 'chat' && (
        <div className={`page chat-page ${bubbleTheme === 'cat' ? 'theme-cat' : ''}`}>
          {chatBg && <div className="chat-bg" style={{ backgroundImage: `url(${chatBg})` }} />}
          <header className="chat-header">
            <button className="icon-btn" onClick={() => setPage('home')} aria-label="返回">
              ‹
            </button>
            <img className="avatar md" src={profile.contactAvatar} alt={profile.contactName} />
            <div className="chat-title">
              <div className="chat-name">{profile.contactName}</div>
              <div className="chat-status">
                <span className={`status-dot ${connected ? 'on' : ''}`} />
                {statusText}
              </div>
            </div>
            <button className="icon-btn chat-call-btn" onClick={openVideoCall} aria-label="视频通话" title="视频通话">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M23 7l-7 5 7 5V7z" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
            </button>
          </header>

          <div className="chat-list" ref={listRef}>
            {messages.map((m) => (
              <div key={m.id} className={`msg-row ${m.from === 'me' ? 'me' : ''}`}>
                <img
                  className="avatar sm"
                  src={m.from === 'me' ? profile.myAvatar : profile.contactAvatar}
                  alt={m.from === 'me' ? profile.myName : profile.contactName}
                />
                <div className="msg-col">
                  <div
                    className="bubble-wrap"
                    onPointerDown={(e) => startLP(e, m)}
                    onPointerMove={moveLP}
                    onPointerUp={cancelLP}
                    onPointerCancel={cancelLP}
                    onPointerLeave={cancelLP}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setActionMsg(m);
                    }}
                  >
                    {m.quote && (
                      <div className="quote-block">
                        <span className="quote-who">{m.quote.name}</span>
                        <span className="quote-text">{m.quote.text}</span>
                      </div>
                    )}
                    {m.kind === 'text' && <div className="bubble">{m.text}</div>}
                    {m.kind === 'image' && m.dataUrl && (
                      <div
                        className="bubble image"
                        onClick={() => {
                          if (!lpFiredRef.current) setViewImg(m);
                          lpFiredRef.current = false;
                        }}
                      >
                        <img src={m.dataUrl} alt="图片" />
                        {m.text && <div className="bubble-caption">{m.text}</div>}
                      </div>
                    )}
                    {m.kind === 'audio' && m.dataUrl && (
                      <div className="bubble audio">
                        <audio controls src={m.dataUrl} />
                      </div>
                    )}
                    {m.kind === 'file' && m.dataUrl && (
                      <div className="bubble file">
                        {m.mimeType?.startsWith('video/') && <video controls src={m.dataUrl} />}
                        {m.mimeType?.startsWith('audio/') && <audio controls src={m.dataUrl} />}
                        <a href={m.dataUrl} download={m.fileName || 'file'}>
                          📎 {m.fileName || '文件'}（点击下载）
                        </a>
                      </div>
                    )}
                  </div>
                  <div className="msg-time">
                    {fmtTime(m.ts)}
                    {m.status === 'sending' ? ' · 发送中' : m.status === 'failed' ? ' · 失败' : ''}
                  </div>
                </div>
              </div>
            ))}
            {typing && (
              <div className="msg-row">
                <img className="avatar sm" src={profile.contactAvatar} alt={profile.contactName} />
                <div className="typing-bubble">游游正在打字…</div>
              </div>
            )}
          </div>

          <div className="composer-area">
            {pendingImage && (
              <div className="pending-image-bar">
                <img className="pending-image-thumb" src={pendingImage} alt="" />
                <span className="pending-image-tip">图片会和文字一起发出去～</span>
                <button className="quote-cancel" onClick={() => setPendingImage('')} aria-label="取消图片">
                  ✕
                </button>
              </div>
            )}
            {quoteMsg && (
              <div className="quote-bar">
                <div className="quote-bar-text">
                  <span className="quote-who">
                    {quoteMsg.from === 'me' ? profile.myName : profile.contactName}
                  </span>
                  <span className="quote-preview">{quotePreview(quoteMsg)}</span>
                </div>
                <button className="quote-cancel" onClick={() => setQuoteMsg(null)} aria-label="取消引用">
                  ✕
                </button>
              </div>
            )}
            <div className="composer">
              <button className="tool-btn" onClick={() => imageRef.current?.click()} aria-label="发图片">
                <img className="tool-icon-img" src={iconImage} alt="" />
              </button>
              <input
                ref={imageRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) pickImage(f);
                  e.target.value = '';
                }}
              />
              <button className="tool-btn" onClick={() => fileRef.current?.click()} aria-label="发文件">
                <img className="tool-icon-img" src={iconFile} alt="" />
              </button>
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
              <button
                className={`tool-btn ${recording ? 'rec' : ''}`}
                onClick={recording ? stopRecording : startRecording}
                aria-label="语音"
              >
                {recording ? '■' : <img className="tool-icon-img" src={iconMic} alt="" />}
              </button>
              <input
                className="chat-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && sendText()}
                placeholder={connected ? (pendingImage ? '给这张图配句话…' : '说点什么…') : '离线暂存…'}
              />
              <button className="send-btn" onClick={sendText}>
                发送
              </button>
            </div>
          </div>
        </div>
      )}

      {page === 'mine' && (
        <div className="page mine-page">
          <div className="page-scroll">
            <div className="mine-hero">
              <h2>我的</h2>
              <p>换个头像和名字吧</p>
            </div>
            <div className="card">
              <div className="card-title">👤 我的资料</div>
              <div className="profile-row">
                <img className="avatar xl" src={profile.myAvatar} alt="我" />
                <button className="btn small" onClick={() => avatarRef.current?.click()}>
                  换头像
                </button>
                <input
                  ref={avatarRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setAvatarFromFile(f, 'myAvatar');
                    e.target.value = '';
                  }}
                />
              </div>
              <div className="field">
                <span>我的名字</span>
                <input
                  className="text-input"
                  value={profile.myName}
                  maxLength={12}
                  onChange={(e) => setProfile({ ...profile, myName: e.target.value })}
                />
              </div>
            </div>

            <div className="card">
              <div className="card-title">🐋 游游的资料</div>
              <div className="profile-row">
                <img className="avatar xl" src={profile.contactAvatar} alt="游游" />
                <button className="btn small" onClick={() => contactAvatarRef.current?.click()}>
                  换头像
                </button>
                <input
                  ref={contactAvatarRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setAvatarFromFile(f, 'contactAvatar');
                    e.target.value = '';
                  }}
                />
              </div>
              <div className="field">
                <span>游游的名字</span>
                <input
                  className="text-input"
                  value={profile.contactName}
                  maxLength={12}
                  onChange={(e) => setProfile({ ...profile, contactName: e.target.value })}
                />
              </div>
            </div>

            <button className="btn block primary" onClick={saveProfile}>
              保存资料
            </button>

            <div className="card" style={{ marginTop: 12 }}>
              <button className="btn block ghost" onClick={() => setPage('settings')}>
                去设置（通知 / 手机操控 / 壁纸）
              </button>
            </div>
          </div>
          {tabbar}
        </div>
      )}

      {page === 'settings' && (
        <div className="page settings-page">
          <div className="topbar">
            <button className="icon-btn" onClick={() => setPage('mine')} aria-label="返回">
              ‹
            </button>
            <div className="topbar-title">设置</div>
          </div>
          <div className="page-scroll">
            <div className="card">
              <div className="card-title">🎨 壁纸</div>
              <div className="row">
                <span>给鲸喜换个背景吧</span>
                <button className="btn small primary" onClick={() => setPage('wallpapers')}>
                  去逛逛
                </button>
              </div>
            </div>

            <div className="card">
              <div className="card-title">🔔 通知与提醒</div>
              <div className="row">
                <span>通知权限：{notifyReady ? '已允许' : '未允许'}</span>
                <button className="btn small" onClick={ensureNotifications}>
                  检查
                </button>
              </div>
              <div className="hint">到点提醒靠系统通知，需要允许通知和精准闹钟。</div>
              {reminders.length > 0 && (
                <div className="hint">
                  {reminders.map((r) => `${new Date(r.at).toLocaleString()} ${r.text}`).join('；')}
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-title">📱 手机操控</div>
              <div className="row">
                <span>
                  无障碍权限：{phoneEnabled === null ? '本机不支持' : phoneEnabled ? '已开启' : '未开启'}
                </span>
                <button className="btn small" onClick={checkPhone}>
                  刷新
                </button>
              </div>
              <button className="btn block primary" onClick={openPhoneSettings}>
                去开启手机操控
              </button>
              <div className="hint">
                开启后游游可以看当前屏幕、点按钮、滑动和输入文字，帮你刷 B 站、看抖音、用微信。不用时可在系统设置里随时关掉。
              </div>
            </div>

            <div className="card">
              <div className="card-title">🎨 聊天气泡</div>
              <div className="row">
                <span>给聊天换个皮肤吧</span>
                <div className="bubble-theme-pick">
                  <button
                    className={`btn small ${bubbleTheme === 'default' ? 'primary' : ''}`}
                    onClick={() => changeBubbleTheme('default')}
                  >
                    蓝鲸泡泡
                  </button>
                  <button
                    className={`btn small ${bubbleTheme === 'cat' ? 'primary' : ''}`}
                    onClick={() => changeBubbleTheme('cat')}
                  >
                    猫猫主题
                  </button>
                </div>
              </div>
              <div className="hint">猫猫主题会给气泡换上奶油橘和粉粉的配色，还有小爪子 🐾</div>
            </div>

            <div className="card">
              <div className="card-title">🧭 诊断</div>
              <button className="btn block ghost" onClick={() => setShowDiag(!showDiag)}>
                {showDiag ? '收起日志' : '查看诊断日志'}
              </button>
              {showDiag && <pre className="diag">{diag.join('\n')}</pre>}
            </div>

            <div className="hint" style={{ textAlign: 'center' }}>
              鲸喜 · 游游陪着你
            </div>
          </div>
        </div>
      )}

      {page === 'wallpapers' && (
        <div className="page wallpapers-page">
          <div className="topbar">
            <button className="icon-btn" onClick={() => setPage('settings')} aria-label="返回设置">
              ‹
            </button>
            <div className="topbar-title">壁纸</div>
          </div>
          <div className="page-scroll">
            <button className="btn block primary" onClick={() => wallpaperFileRef.current?.click()}>
              上传壁纸
            </button>
            <input
              ref={wallpaperFileRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) openCrop(f);
                e.target.value = '';
              }}
            />
            <div className="hint">上传后拖动框选，选出适合屏幕显示的那一块。</div>
            <div style={{ height: 6 }} />
            {wallpapers.length === 0 ? (
              <div className="wp-empty">还没有壁纸呀，先传一张吧～</div>
            ) : (
              <div className="wp-grid">
                {wallpapers.map((w) => (
                  <div key={w.id} className="wp-card">
                    <img className="wp-img" src={w.dataUrl} alt={w.name} />
                    <div className="wp-name">{w.name}</div>
                    <div className="wp-actions">
                      <button className="chip" onClick={() => applyWallpaper(w.id, 'main')}>
                        主界面
                      </button>
                      <button className="chip" onClick={() => applyWallpaper(w.id, 'chat')}>
                        聊天
                      </button>
                      <button className="chip" onClick={() => applyWallpaper(w.id, 'all')}>
                        全部
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {videoCall && (
        <div className="video-call-mask">
          <div className="video-call-top">
            <div className="video-call-title">和 {profile.contactName} 视频通话中…</div>
            <button className="video-call-close" onClick={closeVideoCall} aria-label="挂断">
              ✕
            </button>
          </div>
          <div className="video-call-stage">
            {videoReady ? (
              <video ref={videoRef} className="video-call-video" autoPlay playsInline muted />
            ) : (
              <div className="video-call-fallback">
                <img className="avatar xl" src={profile.contactAvatar} alt="" />
                <div>相机还没打开…</div>
                <button
                  className="btn small primary"
                  onClick={() => {
                    setVideoCall(false);
                    videoCaptureRef.current?.click();
                  }}
                >
                  用系统相机拍一张
                </button>
                <input
                  ref={videoCaptureRef}
                  type="file"
                  accept="image/*"
                  capture="user"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) pickImage(f);
                    e.target.value = '';
                  }}
                />
              </div>
            )}
            <div className="video-call-pip">
              <img src={profile.contactAvatar} alt={profile.contactName} />
              <span>
                {profile.contactName} · {callStatus === 'connecting' ? '连接中…' : callStatus === 'listening' ? '在听你说' : callStatus === 'thinking' ? '在想…' : callStatus === 'speaking' ? '在说话' : '在线'}
              </span>
            </div>
            {callText && <div className="video-call-caption">{callText}</div>}
          </div>
          <div className="video-call-actions">
            <button className="video-call-btn ghost" onClick={sendVideoFrame}>
              拍给游游看
            </button>
            <button
              className={`video-call-btn talk${callTalking ? ' active' : ''}`}
              onPointerDown={(e) => { e.preventDefault(); void startCallTalk(); }}
              onPointerUp={(e) => { e.preventDefault(); stopCallTalk(); }}
              onPointerCancel={stopCallTalk}
              onContextMenu={(e) => e.preventDefault()}
            >
              {callTalking ? '松开发送…' : '按住说话'}
            </button>
            <button className="video-call-btn ghost" onClick={closeVideoCall}>
              挂断
            </button>
          </div>
        </div>
      )}

      {cropModal}

      {viewImg && viewImg.dataUrl && (
        <div className="viewer-mask" onClick={() => setViewImg(null)}>
          <div className="viewer-close">✕</div>
          <img
            className="viewer-img"
            src={viewImg.dataUrl}
            alt="图片"
            draggable={false}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => startLP(e, viewImg)}
            onPointerMove={moveLP}
            onPointerUp={cancelLP}
            onPointerCancel={cancelLP}
            onContextMenu={(e) => {
              e.preventDefault();
              setActionMsg(viewImg);
            }}
          />
          <div className="viewer-hint">长按图片保存 · 点空白关闭</div>
        </div>
      )}

      {actionMsg && (
        <div className="sheet-mask" onClick={() => setActionMsg(null)}>
          <div className="action-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="action-title">
              {actionMsg.from === 'me' ? profile.myName : profile.contactName} · {fmtTime(actionMsg.ts)}
            </div>
            {actionMsg.kind === 'image' && actionMsg.dataUrl && (
              <button
                className="sheet-btn"
                onClick={() => {
                  setViewImg(actionMsg);
                  setActionMsg(null);
                }}
              >
                查看图片
              </button>
            )}
            <button
              className="sheet-btn"
              onClick={() => {
                setQuoteMsg(actionMsg);
                setActionMsg(null);
              }}
            >
              引用
            </button>
            {(actionMsg.kind === 'text' || actionMsg.kind === 'image' || actionMsg.kind === 'file') && (
              <button className="sheet-btn" onClick={() => copyMsg(actionMsg)}>
                复制
              </button>
            )}
            {(actionMsg.kind === 'image' || actionMsg.kind === 'file') && actionMsg.dataUrl && (
              <button className="sheet-btn" onClick={() => saveMedia(actionMsg)}>
                {actionMsg.kind === 'image' ? '保存图片' : '保存文件'}
              </button>
            )}
            <button className="sheet-btn cancel" onClick={() => setActionMsg(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
