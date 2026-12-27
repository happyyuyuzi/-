package com.dafeiyu.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;

/** 游游的闹钟：到点弹全屏通知并播放游游声音（循环响铃，30秒后自动停）。 */
public class JingxiAlarmReceiver extends BroadcastReceiver {
    public static final String ACTION = "com.jingxi.chat.ALARM";
    public static final String CHANNEL_ID = "jingxi_alarm_v2";
    public static final int NOTIF_ID = 2001;

    private static MediaPlayer player;
    private static PowerManager.WakeLock wakeLock;
    private static Handler stopHandler;

    public static void stopSound() {
        try {
            if (player != null) {
                player.stop();
                player.release();
                player = null;
            }
        } catch (Exception ignored) {
        }
        try {
            if (wakeLock != null) {
                wakeLock.release();
                wakeLock = null;
            }
        } catch (Exception ignored) {
        }
    }

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            try {
                nm.deleteNotificationChannel("jingxi_alarm");
            } catch (Exception ignored) {
            }
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "游游的闹钟", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("游游叫你起床、提醒你");
            try {
                Uri sound = Uri.parse("android.resource://" + ctx.getPackageName() + "/" + R.raw.yuyou_alarm);
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                ch.setSound(sound, attrs);
            } catch (Exception ignored) {
            }
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String title = intent.getStringExtra("title");
        String text = intent.getStringExtra("text");
        if (title == null || title.isEmpty()) title = "游游的闹钟";
        if (text == null) text = "";
        ensureChannel(ctx);

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentPi = PendingIntent.getActivity(ctx, 0, open, piFlags);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(ctx, CHANNEL_ID)
                : new Notification.Builder(ctx);
        b.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(contentPi)
                .setCategory(Notification.CATEGORY_ALARM)
                .setFullScreenIntent(contentPi, true)
                .setDefaults(Notification.DEFAULT_ALL);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                nm.notify(NOTIF_ID, b.build());
            } catch (Exception ignored) {
            }
        }

        playAlarmSound(ctx);
    }

    private void playAlarmSound(Context ctx) {
        try {
            stopSound();
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(attrs);
            AssetFileDescriptor afd = ctx.getResources().openRawResourceFd(R.raw.yuyou_alarm);
            mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            afd.close();
            mp.setLooping(true);
            mp.prepare();
            mp.start();
            player = mp;

            Vibrator v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null) {
                long[] pattern = {0, 600, 400};
                if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(pattern, 0));
                else v.vibrate(pattern, 0);
            }
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jingxi:alarm");
                wakeLock.acquire(30000);
            }
            if (stopHandler == null) stopHandler = new Handler(Looper.getMainLooper());
            stopHandler.postDelayed(() -> {
                stopSound();
                try {
                    Vibrator v2 = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
                    if (v2 != null) v2.cancel();
                } catch (Exception ignored) {
                }
            }, 30000);
        } catch (Exception ignored) {
        }
    }
}
