package com.dafeiyu.chat;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.net.wifi.WifiManager;
import android.os.PowerManager;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * 鲸喜的常驻前台服务：App 切到后台后仍然保持 WebSocket 连接，
 * 接收游游的消息并弹通知，同时直接执行游游发来的手机操控指令。
 */
public class JingxiService extends Service {
    private static final String WS_URL = "ws://43.142.72.237:9000";
    private static final String AUTH_TOKEN = "3321535932zy";
    private static final String CHANNEL_ID = "jingxi_keepalive";
    private static final String MSG_CHANNEL_ID = "jingxi_messages";
    private static final int NOTIF_ID = 1001;
    private static final long HEARTBEAT_MS = 15000;
    private static final long DEAD_MS = 45000;
    private static final long RECONNECT_MS = 5000;

    public static volatile boolean isRunning = false;
    /** 常驻服务收到的最近消息（原始 JSON），供 App 打开时立即显示，不依赖网页端重连。 */
    public static final java.util.List<String> recentMessages =
            java.util.Collections.synchronizedList(new java.util.ArrayList<String>());
    private static final int RECENT_MAX = 30;

    private OkHttpClient client;
    private volatile WebSocket ws;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final java.util.concurrent.ExecutorService executor = java.util.concurrent.Executors.newCachedThreadPool();
    private volatile boolean running = false;
    private volatile boolean reconnectScheduled = false;
    private volatile long lastMsgAt = 0;
    private int retry = 0;
    private int msgId = 100;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private final Runnable heartbeat = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            long now = System.currentTimeMillis();
            WebSocket w = ws;
            if (w == null || now - lastMsgAt > DEAD_MS) {
                closeSocket();
                retry = 0;
                scheduleReconnect();
            } else {
                try {
                    w.send("{\"type\":\"ping\"}");
                } catch (Exception ignored) {
                }
            }
            handler.postDelayed(this, HEARTBEAT_MS);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        isRunning = true;
        createChannels();
        startForeground(NOTIF_ID, buildKeepAliveNotification());
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jingxi:keepalive");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "jingxi:wifi");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
        client = new OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .retryOnConnectionFailure(true)
                .pingInterval(20, TimeUnit.SECONDS)
                .build();
        connect();
        handler.postDelayed(heartbeat, HEARTBEAT_MS);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try {
            Intent svc = new Intent(getApplicationContext(), JingxiService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(svc);
            else startService(svc);
        } catch (Exception ignored) {
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        isRunning = false;
        handler.removeCallbacksAndMessages(null);
        executor.shutdownNow();
        closeSocket();
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "鲸喜后台", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("保持鲸喜在后台运行");
            nm.createNotificationChannel(ch);
            NotificationChannel msg = new NotificationChannel(MSG_CHANNEL_ID, "游游的消息", NotificationManager.IMPORTANCE_HIGH);
            nm.createNotificationChannel(msg);
        }
    }

    private PendingIntent openAppIntent(int requestCode) {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, requestCode, open, flags);
    }

    private Notification buildKeepAliveNotification() {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("鲸喜在陪你")
                .setContentText("后台守着消息，随时能帮你看手机")
                .setOngoing(true)
                .setContentIntent(openAppIntent(1));
        return b.build();
    }

    private void closeSocket() {
        WebSocket w = ws;
        ws = null;
        if (w != null) {
            try {
                w.cancel();
            } catch (Exception ignored) {
            }
        }
    }

    private void scheduleReconnect() {
        if (!running || reconnectScheduled) return;
        reconnectScheduled = true;
        long delay = Math.min(30000, RECONNECT_MS * (1 + retry));
        retry++;
        handler.postDelayed(() -> {
            reconnectScheduled = false;
            if (!running) return;
            closeSocket();
            connect();
        }, delay);
    }

    private void connect() {
        if (!running || client == null) return;
        try {
            Request req = new Request.Builder().url(WS_URL).build();
            lastMsgAt = System.currentTimeMillis();
            ws = client.newWebSocket(req, new WebSocketListener() {
                @Override
                public void onOpen(WebSocket webSocket, Response response) {
                    retry = 0;
                    lastMsgAt = System.currentTimeMillis();
                    webSocket.send("{\"token\":\"" + AUTH_TOKEN + "\",\"role\":\"native\"}");
                }

                @Override
                public void onMessage(WebSocket webSocket, String text) {
                    lastMsgAt = System.currentTimeMillis();
                    handleMessage(webSocket, text);
                }

                @Override
                public void onClosed(WebSocket webSocket, int code, String reason) {
                    if (ws == webSocket) ws = null;
                    scheduleReconnect();
                }

                @Override
                public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                    if (ws == webSocket) ws = null;
                    scheduleReconnect();
                }
            });
        } catch (Exception e) {
            scheduleReconnect();
        }
    }

    private void handleMessage(WebSocket socket, String text) {
        try {
            JSONObject data = new JSONObject(text);
            String type = data.optString("type");
            if ("ping".equals(type)) {
                try {
                    socket.send("{\"type\":\"pong\"}");
                } catch (Exception ignored) {
                }
                return;
            }
            if ("pong".equals(type)) return;
            if ("reminder".equals(type)) {
                long at = data.optLong("at", 0);
                String title = data.optString("title", "游游的闹钟");
                String remText = data.optString("text", "");
                if (at > 0 && !remText.isEmpty()) scheduleAlarm(getApplicationContext(), at, title, remText);
                return;
            }
            if ("phone_action".equals(type)) {
                final String action = data.optString("action");
                final JSONObject args = data.optJSONObject("args");
                final String id = data.optString("id");
                executor.execute(() -> {
                    String resultJson;
                    try {
                        resultJson = PhoneControlService.execute(action, args == null ? new JSONObject() : args);
                    } catch (Exception e) {
                        resultJson = "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e)) + "}";
                    }
                    boolean ok = false;
                    String err = null;
                    try {
                        JSONObject r = new JSONObject(resultJson);
                        ok = r.optBoolean("ok", false);
                        if (r.has("error")) err = r.optString("error", null);
                    } catch (Exception ignored) {
                    }
                    JSONObject out = new JSONObject();
                    try {
                        out.put("type", "phone_result");
                        out.put("id", id);
                        out.put("ok", ok);
                        out.put("data", resultJson);
                        if (err != null) out.put("error", err);
                    } catch (Exception ignored) {
                    }
                    try {
                        socket.send(out.toString());
                    } catch (Exception ignored) {
                    }
                });
                return;
            }
            if ("message".equals(type) || "audio".equals(type) || "file".equals(type)) {
                synchronized (recentMessages) {
                    recentMessages.add(text);
                    while (recentMessages.size() > RECENT_MAX) {
                        recentMessages.remove(0);
                    }
                }
            }
            boolean isAI = "audio".equals(type) || !"me".equals(data.optString("from", ""));
            if (isAI && !MainActivity.isAppVisible) {
                String content = data.optString("text", "");
                if (content.isEmpty()) {
                    if (!data.optString("image", "").isEmpty()) {
                        content = "给你发来一张图片";
                    } else {
                        content = "message".equals(type) ? "给你发来一条消息" : "给你发来一条语音";
                    }
                }
                showMessageNotification(content);
            }
        } catch (Exception ignored) {
        }
    }

    public static void scheduleAlarm(Context ctx, long at, String title, String text) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent i = new Intent(ctx, JingxiAlarmReceiver.class);
            i.setAction(JingxiAlarmReceiver.ACTION);
            i.putExtra("title", title);
            i.putExtra("text", text);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            int reqCode = (int) ((System.currentTimeMillis() % 100000) + (at % 1000));
            PendingIntent pi = PendingIntent.getBroadcast(ctx, reqCode, i, flags);
            JingxiAlarmReceiver.ensureChannel(ctx);
            try {
                am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, pi), pi);
            } catch (Exception e) {
                if (Build.VERSION.SDK_INT >= 23) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                } else {
                    am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void showMessageNotification(String content) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            String snippet = content.trim();
            if (snippet.length() > 80) snippet = snippet.substring(0, 80) + "…";
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, MSG_CHANNEL_ID)
                    : new Notification.Builder(this);
            b.setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle("游游")
                    .setContentText(snippet)
                    .setAutoCancel(true)
                    .setContentIntent(openAppIntent(0));
            if (Build.VERSION.SDK_INT >= 21) {
                b.setCategory(Notification.CATEGORY_MESSAGE);
            }
            nm.notify(msgId++, b.build());
        } catch (Exception ignored) {
        }
    }
}
