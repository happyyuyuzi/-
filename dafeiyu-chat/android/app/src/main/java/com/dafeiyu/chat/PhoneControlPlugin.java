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

    @PluginMethod
    public void saveDataUrl(PluginCall call) {
        String dataUrl = call.getString("dataUrl", "");
        String filename = call.getString("filename", "jingxi_file");
        boolean isImage = Boolean.TRUE.equals(call.getBoolean("isImage", false));
        if (dataUrl == null || dataUrl.isEmpty()) {
            call.reject("没有可保存的数据");
            return;
        }
        try {
            String b64 = dataUrl;
            String mime = "application/octet-stream";
            if (dataUrl.startsWith("data:")) {
                int comma = dataUrl.indexOf(',');
                String meta = dataUrl.substring(5, comma);
                int semi = meta.indexOf(';');
                mime = semi > 0 ? meta.substring(0, semi) : meta;
                if (mime.isEmpty()) mime = "application/octet-stream";
                b64 = dataUrl.substring(comma + 1);
            }
            byte[] bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
            filename = filename.replaceAll("[\\\\/:*?\"<>|]", "_");
            if (!filename.contains(".")) {
                filename = filename + (mime.startsWith("image/") ? ".png" : ".bin");
            }
            boolean image = isImage || mime.startsWith("image/");
            android.content.ContentResolver resolver = getContext().getContentResolver();
            android.net.Uri uri = null;
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                android.content.ContentValues values = new android.content.ContentValues();
                values.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, filename);
                values.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime);
                if (image) {
                    values.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_PICTURES + "/鲸喜");
                    uri = resolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                } else {
                    values.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/鲸喜");
                    uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                }
                if (uri != null) {
                    try (java.io.OutputStream os = resolver.openOutputStream(uri)) {
                        if (os == null) throw new java.io.IOException("openOutputStream 失败");
                        os.write(bytes);
                    }
                }
            }
            if (uri == null) {
                java.io.File outDir = new java.io.File(getContext().getExternalFilesDir(null), "saved");
                outDir.mkdirs();
                java.io.File outFile = new java.io.File(outDir, filename);
                try (java.io.FileOutputStream fos = new java.io.FileOutputStream(outFile)) {
                    fos.write(bytes);
                }
                uri = android.net.Uri.fromFile(outFile);
            }
            JSObject r = new JSObject();
            r.put("ok", true);
            r.put("path", uri.toString());
            call.resolve(r);
        } catch (Exception e) {
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", String.valueOf(e));
            call.resolve(r);
        }
    }
}
