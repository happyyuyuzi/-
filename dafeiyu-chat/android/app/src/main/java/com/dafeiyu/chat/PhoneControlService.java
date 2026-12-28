package com.dafeiyu.chat;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Rect;
import android.net.Uri;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;

/**
 * 鲸喜的无障碍操控服务：让游游可以读取当前屏幕上的文字/按钮，
 * 并通过手势点击、滑动、输入文字、打开 App 等。
 * 只在用户于系统设置里手动开启后才会运行。
 */
public class PhoneControlService extends AccessibilityService {

    public static volatile PhoneControlService instance;

    public static boolean isReady() {
        return instance != null;
    }

    @Override
    public void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        super.onDestroy();
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
    }

    /** 统一入口，返回 JSON 字符串。 */
    public static String execute(String action, JSONObject args) {
        if (instance == null) {
            return "{\"ok\":false,\"error\":\"无障碍服务未开启\"}";
        }
        try {
            switch (action) {
                case "screen":
                    return instance.screenJson();
                case "tap":
                    return instance.tap(args.getInt("x"), args.getInt("y"));
                case "swipe":
                    return instance.swipe(
                            args.getInt("x1"), args.getInt("y1"),
                            args.getInt("x2"), args.getInt("y2"),
                            args.optInt("duration", 300));
                case "click_text":
                    return instance.clickText(args.optString("text", ""), args.optBoolean("exact", false));
                case "input_text":
                    return instance.inputText(args.optString("text", ""));
                case "launch":
                    return instance.launchApp(args.optString("app", ""));
                case "open_url":
                    return instance.openUrl(args.optString("url", ""));
                case "back":
                    return instance.globalAction(GLOBAL_ACTION_BACK, "back");
                case "home":
                    return instance.globalAction(GLOBAL_ACTION_HOME, "home");
                case "recents":
                    return instance.globalAction(GLOBAL_ACTION_RECENTS, "recents");
                case "screenshot":
                    return instance.screenshot();
                default:
                    return "{\"ok\":false,\"error\":\"未知操作: " + action + "\"}";
            }
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e)) + "}";
        }
    }

    private AccessibilityNodeInfo root() {
        AccessibilityNodeInfo r = getRootInActiveWindow();
        if (r != null) return r;
        try {
            List<AccessibilityWindowInfo> wins = getWindows();
            if (wins != null) {
                for (AccessibilityWindowInfo w : wins) {
                    try {
                        AccessibilityNodeInfo wr = w.getRoot();
                        if (wr != null) return wr;
                    } catch (Exception ignored) {
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private String screenJson() throws Exception {
        AccessibilityNodeInfo root = root();
        JSONObject out = new JSONObject();
        if (root == null) {
            out.put("package", "");
            out.put("nodes", new JSONArray());
            out.put("count", 0);
            return out.toString();
        }
        try {
            out.put("package", String.valueOf(root.getPackageName()));
        } catch (Exception ignored) {
        }
        JSONArray nodes = new JSONArray();
        Queue<AccessibilityNodeInfo> queue = new ArrayDeque<>();
        List<AccessibilityNodeInfo> all = new ArrayList<>();
        queue.add(root);
        int guard = 0;
        while (!queue.isEmpty() && all.size() < 400 && guard < 3000) {
            guard++;
            AccessibilityNodeInfo n = queue.poll();
            if (n == null) continue;
            CharSequence text = n.getText();
            CharSequence desc = n.getContentDescription();
            boolean hasText = (text != null && text.length() > 0) || (desc != null && desc.length() > 0);
            if (hasText || n.isClickable() || n.isEditable() || n.isScrollable()) {
                all.add(n);
                JSONObject o = new JSONObject();
                o.put("text", text == null ? "" : text.toString());
                o.put("desc", desc == null ? "" : desc.toString());
                String rid = "";
                try {
                    rid = String.valueOf(n.getViewIdResourceName());
                } catch (Exception ignored) {
                    rid = "";
                }
                o.put("id", rid == null || "null".equals(rid) ? "" : rid);
                o.put("cls", String.valueOf(n.getClassName()));
                Rect r = new Rect();
                n.getBoundsInScreen(r);
                JSONArray b = new JSONArray();
                b.put(r.left);
                b.put(r.top);
                b.put(r.right);
                b.put(r.bottom);
                o.put("bounds", b);
                o.put("clickable", n.isClickable());
                o.put("editable", n.isEditable());
                o.put("scrollable", n.isScrollable());
                o.put("focused", n.isFocused());
                o.put("enabled", n.isEnabled());
                nodes.put(o);
            }
            int childCount = n.getChildCount();
            for (int i = 0; i < childCount; i++) {
                try {
                    AccessibilityNodeInfo c = n.getChild(i);
                    if (c != null) queue.add(c);
                } catch (Exception ignored) {
                }
            }
        }
        try {
            out.put("nodes", nodes);
            out.put("count", nodes.length());
            AccessibilityNodeInfo focus = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (focus != null) {
                CharSequence ft = focus.getText();
                out.put("input", ft == null ? "" : ft.toString());
            }
        } catch (Exception ignored) {
        }
        return out.toString();
    }

    private JSONObject ok() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
        } catch (Exception ignored) {
        }
        return o;
    }

    private String tap(int x, int y) {
        dispatchTap(x, y);
        return ok().toString();
    }

    private String swipe(int x1, int y1, int x2, int y2, int duration) {
        Path p = new Path();
        p.moveTo(x1, y1);
        p.lineTo(x2, y2);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(p, 0, Math.max(50, duration));
        GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
        boolean done = dispatchGesture(gesture, null, null);
        JSONObject o = ok();
        try {
            o.put("done", done);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    private void dispatchTap(int x, int y) {
        Path p = new Path();
        p.moveTo(x, y);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(p, 0, 60);
        GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
        dispatchGesture(gesture, null, null);
    }

    private String clickText(String text, boolean exact) {
        if (text == null || text.isEmpty()) return "{\"ok\":false,\"error\":\"缺少 text\"}";
        AccessibilityNodeInfo root = root();
        if (root == null) return "{\"ok\":false,\"error\":\"当前没有可操作的窗口\"}";
        List<AccessibilityNodeInfo> all = collectAll(root, 1500);
        for (AccessibilityNodeInfo n : all) {
            CharSequence t = n.getText();
            CharSequence d = n.getContentDescription();
            String ts = t == null ? "" : t.toString();
            String ds = d == null ? "" : d.toString();
            boolean hit = exact ? (ts.equals(text) || ds.equals(text))
                    : (ts.contains(text) || ds.contains(text));
            if (!hit) continue;
            AccessibilityNodeInfo cur = n;
            while (cur != null) {
                if (cur.isClickable() && cur.isEnabled()) {
                    boolean clicked = cur.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                    JSONObject o = ok();
                    try {
                        o.put("clicked", clicked);
                        o.put("by", "node");
                        o.put("text", ts);
                    } catch (Exception ignored) {
                    }
                    return o.toString();
                }
                cur = cur.getParent();
            }
            Rect r = new Rect();
            n.getBoundsInScreen(r);
            if (r.width() > 0 && r.height() > 0) {
                dispatchTap(r.centerX(), r.centerY());
                JSONObject o = ok();
                try {
                    o.put("clicked", true);
                    o.put("by", "tap");
                    o.put("text", ts);
                    o.put("bounds", new JSONArray(new int[]{r.left, r.top, r.right, r.bottom}));
                } catch (Exception ignored) {
                }
                return o.toString();
            }
        }
        return "{\"ok\":false,\"error\":\"屏幕上没找到文字: " + text + "\"}";
    }

    private List<AccessibilityNodeInfo> collectAll(AccessibilityNodeInfo root, int limit) {
        List<AccessibilityNodeInfo> all = new ArrayList<>();
        Queue<AccessibilityNodeInfo> queue = new ArrayDeque<>();
        queue.add(root);
        while (!queue.isEmpty() && all.size() < limit) {
            AccessibilityNodeInfo n = queue.poll();
            if (n == null) continue;
            all.add(n);
            for (int i = 0; i < n.getChildCount(); i++) {
                try {
                    AccessibilityNodeInfo c = n.getChild(i);
                    if (c != null) queue.add(c);
                } catch (Exception ignored) {
                }
            }
        }
        return all;
    }

    private String inputText(String text) {
        AccessibilityNodeInfo root = root();
        if (root == null) return "{\"ok\":false,\"error\":\"当前没有可操作的窗口\"}";
        AccessibilityNodeInfo target = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (target == null || !target.isEditable()) {
            target = findEditable(root);
        }
        if (target == null) return "{\"ok\":false,\"error\":\"屏幕上没找到输入框\"}";
        Bundle b = new Bundle();
        b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        boolean done = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b);
        JSONObject o = ok();
        try {
            o.put("done", done);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    private AccessibilityNodeInfo findEditable(AccessibilityNodeInfo root) {
        for (AccessibilityNodeInfo n : collectAll(root, 1500)) {
            if (n.isEditable() && n.isEnabled()) return n;
        }
        return null;
    }

    private String screenshot() {
        if (android.os.Build.VERSION.SDK_INT < 30) {
            return "{\"ok\":false,\"error\":\"需要 Android 11 以上\"}";
        }
        try {
            final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
            final String[] res = new String[1];
            takeScreenshot(android.view.Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                @Override
                public void onSuccess(ScreenshotResult result) {
                    try {
                        android.graphics.Bitmap hb = android.graphics.Bitmap.wrapHardwareBuffer(
                                result.getHardwareBuffer(), result.getColorSpace());
                        android.graphics.Bitmap soft = hb != null
                                ? hb.copy(android.graphics.Bitmap.Config.ARGB_8888, false) : null;
                        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                        soft.compress(android.graphics.Bitmap.CompressFormat.JPEG, 70, bos);
                        String b64 = android.util.Base64.encodeToString(bos.toByteArray(), android.util.Base64.NO_WRAP);
                        JSONObject o = new JSONObject();
                        o.put("ok", true);
                        o.put("jpg", b64);
                        o.put("width", soft.getWidth());
                        o.put("height", soft.getHeight());
                        res[0] = o.toString();
                    } catch (Exception e) {
                        res[0] = "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e)) + "}";
                    }
                    latch.countDown();
                }

                @Override
                public void onFailure(int errorCode) {
                    res[0] = "{\"ok\":false,\"error\":\"截屏失败代码 " + errorCode + "\"}";
                    latch.countDown();
                }
            });
            latch.await(10, java.util.concurrent.TimeUnit.SECONDS);
            return res[0] != null ? res[0] : "{\"ok\":false,\"error\":\"截屏超时\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e)) + "}";
        }
    }

    private String launchApp(String app) {
        if (app == null || app.trim().isEmpty()) return "{\"ok\":false,\"error\":\"缺少 app\"}";
        String a = app.trim();
        String lower = a.toLowerCase();
        String pkg = "";
        if (a.contains(".") && !a.contains(" ")) {
            pkg = a;
        } else if (lower.equals("bilibili") || lower.equals("b站") || a.contains("哔哩")) {
            pkg = "tv.danmaku.bili";
        } else if (lower.equals("douyin") || a.contains("抖音")) {
            pkg = "com.ss.android.ugc.aweme";
        } else if (lower.equals("wechat") || lower.equals("weixin") || a.contains("微信")) {
            pkg = "com.tencent.mm";
        } else if (lower.equals("qq")) {
            pkg = "com.tencent.mobileqq";
        }
        try {
            Intent intent = pkg.isEmpty() ? null : getPackageManager().getLaunchIntentForPackage(pkg);
            String foundPkg = pkg;
            if (intent == null) {
                try {
                    Intent main = new Intent(Intent.ACTION_MAIN);
                    main.addCategory(Intent.CATEGORY_LAUNCHER);
                    List<ResolveInfo> apps = getPackageManager().queryIntentActivities(main, 0);
                    String key = lower;
                    ResolveInfo best = null;
                    for (ResolveInfo ri : apps) {
                        CharSequence labelCs = ri.loadLabel(getPackageManager());
                        String label = labelCs == null ? "" : labelCs.toString().toLowerCase();
                        String p = ri.activityInfo.packageName;
                        if (label.equals(key) || p.equalsIgnoreCase(a)) {
                            best = ri;
                            break;
                        }
                        if (best == null && !label.isEmpty() && (label.contains(key) || key.contains(label))) {
                            best = ri;
                        }
                    }
                    if (best != null) {
                        foundPkg = best.activityInfo.packageName;
                        intent = getPackageManager().getLaunchIntentForPackage(foundPkg);
                        if (intent == null) {
                            intent = new Intent(Intent.ACTION_MAIN);
                            intent.addCategory(Intent.CATEGORY_LAUNCHER);
                            intent.setClassName(best.activityInfo.packageName, best.activityInfo.name);
                        }
                    }
                } catch (Exception ignored) {
                }
            }
            if (intent == null) {
                return "{\"ok\":false,\"error\":\"没找到应用: " + a + "\"}";
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            JSONObject o = ok();
            try {
                o.put("package", foundPkg);
            } catch (Exception ignored) {
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e)) + "}";
        }
    }

    private String openUrl(String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            return ok().toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e)) + "}";
        }
    }

    private String globalAction(int action, String name) {
        boolean done = performGlobalAction(action);
        JSONObject o = ok();
        try {
            o.put("done", done);
            o.put("action", name);
        } catch (Exception ignored) {
        }
        return o.toString();
    }
}
