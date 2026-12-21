// SPDX-License-Identifier: AGPL-3.0-only
package com.agent2api.mobile;

import android.app.Dialog;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.List;

/**
 * 手机端内嵌浏览器登录（方案 2，Android 侧）。
 *
 * 打开一个全屏 WebView 登录页，轮询 CookieManager 捕获登录 Cookie 后 resolve { ok, cookie }，
 * JS 侧把 cookie 作为「粘贴 Cookie」提交给网关插件。
 */
@CapacitorPlugin(name = "MobileBrowserLogin")
public class MobileBrowserLoginPlugin extends Plugin {
    private Dialog dialog;
    private WebView webView;
    private Handler handler;
    private boolean finished;

    @PluginMethod
    public void login(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
            call.reject("登录地址无效");
            return;
        }
        List<String> hosts = new ArrayList<>();
        JSONArray hostArr = call.getData().optJSONArray("cookieHosts");
        if (hostArr != null) for (int i = 0; i < hostArr.length(); i++) hosts.add(String.valueOf(hostArr.optString(i)).toLowerCase());
        List<String> required = new ArrayList<>();
        JSONArray reqArr = call.getData().optJSONArray("requiredCookies");
        if (reqArr != null) for (int i = 0; i < reqArr.length(); i++) required.add(reqArr.optString(i));
        int timeoutMs = call.getInt("timeoutMs", 300000);

        getActivity().runOnUiThread(() -> {
            if (dialog != null) { call.reject("已有登录窗口在打开"); return; }
            try {
                dialog = new Dialog(getActivity(), android.R.style.Theme_DeviceDefault_NoActionBar);
                dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
                LinearLayout root = new LinearLayout(getActivity());
                root.setOrientation(LinearLayout.VERTICAL);
                ProgressBar progress = new ProgressBar(getActivity());
                webView = new WebView(getActivity());
                WebSettings ws = webView.getSettings();
                ws.setJavaScriptEnabled(true);
                ws.setDomStorageEnabled(true);
                ws.setUserAgentString(ws.getUserAgentString() + " Agent2API-MobileLogin");
                CookieManager.getInstance().setAcceptCookie(true);
                CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
                webView.setWebViewClient(new WebViewClient());
                webView.setWebChromeClient(new WebChromeClient());
                Button close = new Button(getActivity());
                close.setText("关闭");
                close.setOnClickListener(v -> finish(call, null, "已取消登录"));
                root.addView(progress, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 8));
                root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
                root.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                dialog.setContentView(root);
                dialog.setCancelable(false);
                webView.loadUrl(url);
                dialog.show();

                handler = new Handler(Looper.getMainLooper());
                final long started = System.currentTimeMillis();
                final Runnable poll = new Runnable() {
                    @Override public void run() {
                        if (finished) return;
                        if (System.currentTimeMillis() - started > timeoutMs) { finish(call, null, "登录超时，请重试"); return; }
                        String current = webView.getUrl();
                        if (current != null) {
                            String cookies = CookieManager.getInstance().getCookie(current);
                            if (cookies != null && !cookies.isEmpty()) {
                                String lower = cookies.toLowerCase();
                                boolean ok = true;
                                for (String name : required) if (!lower.contains(name.toLowerCase() + "=")) { ok = false; break; }
                                if (ok && (hosts.isEmpty() || hostsMatch(current, hosts))) {
                                    finish(call, cookies, null);
                                    return;
                                }
                            }
                        }
                        handler.postDelayed(this, 800);
                    }
                };
                handler.postDelayed(poll, 800);
            } catch (Exception e) {
                call.reject("打开登录窗口失败：" + e.getMessage());
            }
        });
    }

    private boolean hostsMatch(String url, List<String> hosts) {
        try {
            String host = new java.net.URL(url).getHost().toLowerCase();
            for (String h : hosts) {
                String bare = h.startsWith(".") ? h.substring(1) : h;
                if (host.equals(bare) || host.endsWith("." + bare)) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    private void finish(PluginCall call, String cookie, String error) {
        if (finished) return;
        finished = true;
        getActivity().runOnUiThread(() -> {
            if (handler != null) handler.removeCallbacksAndMessages(null);
            try { if (webView != null) { webView.stopLoading(); webView.destroy(); } } catch (Exception ignored) {}
            try { if (dialog != null) dialog.dismiss(); } catch (Exception ignored) {}
            webView = null; dialog = null; finished = false;
            if (cookie != null) call.resolve(new com.getcapacitor.JSObject().put("ok", true).put("cookie", cookie));
            else call.reject(error == null ? "登录失败" : error);
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        finish(call, null, "已取消登录");
        // finish 内部会 resolve/reject 传入的 call；cancel 自己单独 resolve
        try { call.resolve(); } catch (Exception ignored) {}
    }
}
