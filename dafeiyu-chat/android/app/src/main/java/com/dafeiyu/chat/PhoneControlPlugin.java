package com.dafeiyu.chat;

import android.content.Intent;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

@CapacitorPlugin(name = "PhoneControl")
public class PhoneControlPlugin extends Plugin {

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        MainActivity.isAppVisible = true;
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        MainActivity.isAppVisible = false;
    }

    @PluginMethod
    public void getRecentMessages(PluginCall call) {
        JSArray arr = new JSArray();
        synchronized (JingxiService.recentMessages) {
            for (String s : JingxiService.recentMessages) {
                try {
                    arr.put(new JSONObject(s));
                } catch (Exception ignored) {
                }
            }
        }
        JSObject r = new JSObject();
        r.put("messages", arr);
        call.resolve(r);
    }

    @PluginMethod
    public void isEnabled(PluginCall call) {
        JSObject r = new JSObject();
        r.put("enabled", PhoneControlService.isReady());
        call.resolve(r);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e));
        }
    }

    @PluginMethod
    public void execute(PluginCall call) {
        if (!PhoneControlService.isReady()) {
            call.reject("无障碍操控还没开启");
            return;
        }
        String action = call.getString("action", "");
        String argsStr = call.getString("args", "{}");
        try {
            JSONObject args = new JSONObject(argsStr == null || argsStr.isEmpty() ? "{}" : argsStr);
            String data = PhoneControlService.execute(action, args);
            JSObject r = new JSObject();
            r.put("ok", true);
            r.put("data", data);
            call.resolve(r);
        } catch (Exception e) {
            call.reject(String.valueOf(e));
        }
    }
}
