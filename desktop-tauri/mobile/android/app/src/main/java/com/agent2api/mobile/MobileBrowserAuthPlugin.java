// SPDX-License-Identifier: AGPL-3.0-only
// A2A-AUTH-BROWSER-FIX：Android 系统浏览器授权。使用已注册的 agent2api-auth scheme 回跳，MainActivity 转交回调 URL。
package com.agent2api.mobile;

import android.content.Context;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MobileBrowserAuth")
public class MobileBrowserAuthPlugin extends Plugin {
    private static MobileBrowserAuthPlugin active;
    private static volatile String coldCallback;
    private PluginCall pending;

    @Override public void load() { active = this; String saved = getContext().getSharedPreferences("a2a_browser_auth", Context.MODE_PRIVATE).getString("pending_callback", ""); if (saved != null && !saved.isEmpty()) { coldCallback = saved; getContext().getSharedPreferences("a2a_browser_auth", Context.MODE_PRIVATE).edit().remove("pending_callback").apply(); } }
    @Override protected void handleOnDestroy() { if (active == this) active = null; pending = null; }

    @PluginMethod
    public void open(PluginCall call) {
        String raw = call.getString("url", "");
        String scheme = call.getString("callbackScheme", "");
        if (raw == null || !(raw.startsWith("https://") || raw.startsWith("http://"))
                || scheme == null || !scheme.matches("[a-z][a-z0-9+.-]*")) {
            call.reject("系统浏览器授权地址或回调协议无效"); return;
        }
        if (!"agent2api-auth".equals(scheme)) { call.reject("系统浏览器回调协议不受支持"); return; }
        if (pending != null) pending.reject("已有系统浏览器授权进行中");
        pending = call;
        getContext().getSharedPreferences("a2a_browser_auth", Context.MODE_PRIVATE).edit().putString("pending_callback", "").apply();
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(raw));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException error) {
            pending = null; call.reject("无法打开系统浏览器", error);
        }
    }

    @PluginMethod
    public void consume(PluginCall call) {
        String saved = coldCallback; coldCallback = null;
        if (getContext() != null) getContext().getSharedPreferences("a2a_browser_auth", Context.MODE_PRIVATE).edit().remove("pending_callback").apply();
        if (saved == null || saved.isEmpty()) { call.resolve(new JSObject()); return; }
        JSObject result = new JSObject(); result.put("callbackUrl", saved); call.resolve(result);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        PluginCall pendingCall = pending; pending = null;
        if (pendingCall != null) pendingCall.reject("系统浏览器授权已取消");
        call.resolve();
    }

    static boolean receiveCallback(String rawUrl) {
        if (rawUrl == null || !rawUrl.startsWith("agent2api-auth:") || rawUrl.length() > 16384) return false;
        MobileBrowserAuthPlugin plugin = active;
        Context ctx = plugin != null ? plugin.getContext() : null;
        if (ctx != null) ctx.getSharedPreferences("a2a_browser_auth", Context.MODE_PRIVATE).edit().putString("pending_callback", rawUrl).apply();
        if (plugin == null || plugin.pending == null) {
            // 冷启动/进程被杀后没有待结 JS Promise：缓存一次性回调，JS 重新挂载通过 consume() 取回。
            coldCallback = rawUrl;
            return true;
        }
        PluginCall call = plugin.pending; plugin.pending = null;
        // 成功直接交付本次 Promise 后也清除持久缓存，避免下次 consume 重复提交。
        if (ctx != null) ctx.getSharedPreferences("a2a_browser_auth", Context.MODE_PRIVATE).edit().remove("pending_callback").apply();
        coldCallback = null;
        JSObject result = new JSObject(); result.put("ok", true); result.put("callbackUrl", rawUrl);
        call.resolve(result); return true;
    }
}
