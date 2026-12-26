package com.dafeiyu.chat;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    public static volatile boolean isAppVisible = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PhoneControlPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        try {
            Intent svc = new Intent(this, JingxiService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svc);
            } else {
                startService(svc);
            }
        } catch (Exception ignored) {
        }
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1001);
                }
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        isAppVisible = true;
    }

    @Override
    protected void onPause() {
        isAppVisible = false;
        super.onPause();
    }
}
