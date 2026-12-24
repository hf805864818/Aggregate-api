// SPDX-License-Identifier: AGPL-3.0-only
package com.agent2api.mobile;

import android.app.Dialog;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * 手机端通用登录 WebView（Android 侧）。
 *
 * 一个原生容器同时支持两种宿主登录协议：
 *   1. 回调型（captureCookies=false）：打开授权页，拦截回环 / 自定义协议回调，
 *      把完整回调 URL 交回 JS，由 JS 提交 /api/session/login/callback 或托管 interaction；
 *   2. Cookie 型（captureCookies=true）：打开官方登录页，用户完成后点「完成登录」，
 *      只读取 allowedHosts 声明的域内 Cookie 并回传（不读取页面存储，不注入脚本）。
 *
 * 不按插件实现登录逻辑：登录页、允许域、回调目标全部来自宿主 login.start 的结果。
 */
@CapacitorPlugin(name = "MobileBrowserLogin")
public class MobileBrowserLoginPlugin extends Plugin {
    private static final String[] AUTH_QUERY_KEYS = {"code", "authorization_code", "state", "error", "error_description"};

    private Dialog dialog;
    private WebView webView;
    private Handler handler;
    private PluginCall activeCall;
    private boolean finished;
    private boolean captureCookies;
    private boolean captureCallback;
    private boolean captureStorage;
    private List<String> storageKeys = new ArrayList<>();
    private String allowedOrigin = "";
    private String startUrl;
    private List<String> allowedHosts = new ArrayList<>();
    private List<String> callbackTargets = new ArrayList<>();
    private String lastError = "";

    @PluginMethod
    public void openAuth(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
            call.reject("登录地址无效");
            return;
        }
        final List<String> hosts = new ArrayList<>();
        JSONArray hostArr = call.getData().optJSONArray("allowedHosts");
        if (hostArr != null) {
            for (int i = 0; i < hostArr.length(); i++) {
                String host = normalizeHost(hostArr.optString(i));
                if (!host.isEmpty() && !hosts.contains(host)) hosts.add(host);
            }
        }
        final List<String> targets = new ArrayList<>();
        JSONArray targetArr = call.getData().optJSONArray("callbackTargets");
        if (targetArr != null) {
            for (int i = 0; i < targetArr.length(); i++) {
                String target = targetArr.optString(i);
                if (target != null && (target.startsWith("http://") || target.startsWith("https://"))) targets.add(target);
            }
        }
        final boolean captureCookies = call.getBoolean("captureCookies", false);
        final boolean captureCallback = call.getBoolean("captureCallback", true);
        // A2A-MOBILE-AUTH-PLUGIN-FIX：受控 localStorage 捕获（仅 HTTPS 与精确 origin），
        // 只读调用方声明的 key；登录窗口关闭后立即结束，不暴露 JS bridge 给页面。
        final boolean captureStorage = call.getBoolean("captureStorage", false);
        final List<String> storageKeys = new ArrayList<>();
        JSONArray keysArr = call.getData().optJSONArray("storageKeys");
        if (keysArr != null) {
            for (int i = 0; i < keysArr.length() && i < 16; i++) {
                String key = keysArr.optString(i);
                if (key != null && key.matches("[A-Za-z0-9_.-]{1,64}") && !storageKeys.contains(key)) storageKeys.add(key);
            }
        }
        final int timeoutMs = Math.max(30_000, Math.min(call.getInt("timeoutMs", 300_000), 15 * 60_000));

        getActivity().runOnUiThread(() -> {
            if (getActivity() == null || getActivity().isFinishing() || getActivity().isDestroyed()) {
                call.reject("当前无法打开登录窗口");
                return;
            }
            if (dialog != null) {
                call.reject("已有登录窗口在打开");
                return;
            }
            try {
                activeCall = call;
                this.captureCookies = captureCookies;
                this.captureCallback = captureCallback;
                this.captureStorage = captureStorage;
                this.storageKeys = storageKeys;
                this.allowedOrigin = originOf(url);
                this.startUrl = url;
                this.allowedHosts = hosts;
                this.callbackTargets = targets;
                this.lastError = "";
                this.finished = false;

                dialog = new Dialog(getActivity(), android.R.style.Theme_DeviceDefault_NoActionBar);
                dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
                LinearLayout root = new LinearLayout(getActivity());
                root.setOrientation(LinearLayout.VERTICAL);

                LinearLayout bar = new LinearLayout(getActivity());
                bar.setOrientation(LinearLayout.HORIZONTAL);
                bar.setPadding(24, 16, 24, 8);
                TextView title = new TextView(getActivity());
                // A2A-MOBILE-AUTH-CLOSE-GUARD-FIX：回调型顶栏说明需等待自动回调；
                // 仅手工捕获型才提供“完成登录”。
                boolean manualCapture = captureCookies || captureStorage;
                title.setText(manualCapture ? "登录完成后点右侧「完成登录」" : "登录后自动返回；未返回可取消");
                title.setTextColor(Color.DKGRAY);
                title.setTextSize(14f);
                bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                if (captureCookies || captureStorage) {
                    Button done = new Button(getActivity());
                    done.setText("完成登录");
                    done.setOnClickListener(v -> {
                        if (captureStorage) submitStorage();
                        else submitCookies();
                    });
                    bar.addView(done);
                }
                Button close = new Button(getActivity());
                close.setText(manualCapture ? "关闭" : "取消登录");
                close.setOnClickListener(v -> {
                    if (manualCapture) {
                        finishWithError("已取消登录", true);
                        return;
                    }
                    new android.app.AlertDialog.Builder(getActivity())
                        .setTitle("取消登录？")
                        .setMessage("当前页面尚未把授权回调交给 App。关闭会取消本次登录，不会保存刚才的网站登录状态；请在网页里继续完成授权，等待自动返回 App。")
                        .setNegativeButton("继续登录", null)
                        .setPositiveButton("取消登录", (d, which) -> finishWithError("已取消登录", true))
                        .show();
                });
                bar.addView(close);
                root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

                ProgressBar progress = new ProgressBar(getActivity(), null, android.R.attr.progressBarStyleHorizontal);
                progress.setMax(100);
                root.addView(progress, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 8));

                webView = new WebView(getActivity());
                WebSettings ws = webView.getSettings();
                ws.setJavaScriptEnabled(true);
                ws.setDomStorageEnabled(true);
                ws.setSupportMultipleWindows(true);
                ws.setJavaScriptCanOpenWindowsAutomatically(true);
                ws.setAllowFileAccess(false);
                ws.setAllowContentAccess(false);
                CookieManager.getInstance().setAcceptCookie(true);
                CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

                webView.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onProgressChanged(WebView view, int newProgress) {
                        progress.setProgress(newProgress);
                    }

                    @Override
                    public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
                        // 第三方登录常以 window.open / target=_blank 打开：在同一窗口加载以保持登录态与回调拦截。
                        final WebView popup = new WebView(getActivity());
                        popup.getSettings().setJavaScriptEnabled(true);
                        popup.getSettings().setDomStorageEnabled(true);
                        popup.getSettings().setAllowFileAccess(false);
                        popup.getSettings().setAllowContentAccess(false);
                        CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true);
                        popup.setWebViewClient(new WebViewClient() {
                            @Override
                            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                                String target = request == null || request.getUrl() == null ? "" : request.getUrl().toString();
                                return openPopupTarget(target);
                            }

                            @Override
                            @SuppressWarnings("deprecation")
                            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                                return openPopupTarget(url);
                            }
                        });
                        if (resultMsg != null && resultMsg.obj instanceof WebView.WebViewTransport) {
                            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                            transport.setWebView(popup);
                            resultMsg.sendToTarget();
                            return true;
                        }
                        // 极少数机型不提供 transport：退回读取链接地址。
                        WebView.HitTestResult result = view.getHitTestResult();
                        String data = result == null ? null : result.getExtra();
                        if (data != null && (data.startsWith("http://") || data.startsWith("https://"))) {
                            view.loadUrl(data);
                        }
                        popup.destroy();
                        return true;
                    }
                });

                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        return handleNavigation(request.getUrl() == null ? "" : request.getUrl().toString());
                    }

                    @Override
                    @SuppressWarnings("deprecation")
                    public boolean shouldOverrideUrlLoading(WebView view, String url) {
                        return handleNavigation(url);
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        progress.setProgress(100);
                    }

                    @Override
                    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                        if (request != null && request.isForMainFrame()) {
                            lastError = error == null ? "" : String.valueOf(error.getDescription());
                        }
                    }
                });

                root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
                dialog.setContentView(root);
                dialog.setCancelable(false);
                dialog.show();
                webView.loadUrl(url);

                handler = new Handler(Looper.getMainLooper());
                handler.postDelayed(() -> {
                    if (!finished) finishWithError("登录超时，请重试", true);
                }, timeoutMs);
            } catch (Exception e) {
                call.reject("打开登录窗口失败：" + e.getMessage());
                resetState();
            }
        });
    }

    private static String normalizeHost(String raw) {
        if (raw == null) return "";
        String host = raw.trim().toLowerCase(Locale.ROOT);
        while (host.startsWith("*.") || host.startsWith(".")) host = host.substring(host.indexOf('.') + 1);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        if (host.contains("/") || host.contains(" ")) return "";
        return host;
    }

    /** 返回 true 表示拦截本次导航（回调已交给 JS，或非 http(s) 的自定义协议不支持的导航）。 */
    private boolean handleNavigation(String rawUrl) {
        if (finished || rawUrl == null || rawUrl.isEmpty()) return false;
        if (rawUrl.equals(startUrl)) return false;
        Uri uri = Uri.parse(rawUrl);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("http") || scheme.equals("https")) {
            if (!captureCallback) return false;
            if (matchesCallbackTarget(rawUrl) || (callbackTargets.isEmpty() && isLoopbackCallback(uri, rawUrl))) {
                resolveCallback(rawUrl);
                return true;
            }
            return false;
        }
        // about / javascript / data / blob / file 等由 WebView 自行处理
        if (scheme.equals("about") || scheme.equals("javascript") || scheme.equals("data") || scheme.equals("blob") || scheme.equals("file")) {
            return false;
        }
        // 自定义协议（office-raccoon://、orcaterm:// 等）：只有回调型流程才交回 JS。
        if (captureCallback) {
            resolveCallback(rawUrl);
        }
        return true;
    }

    private boolean matchesCallbackTarget(String rawUrl) {
        try {
            URI url = URI.create(rawUrl);
            String scheme = lower(url.getScheme());
            String host = lower(url.getHost());
            int port = effectivePort(url.getScheme(), url.getPort());
            String path = url.getPath() == null || url.getPath().isEmpty() ? "/" : url.getPath();
            for (String rawTarget : callbackTargets) {
                URI target = URI.create(rawTarget);
                if (!scheme.equals(lower(target.getScheme()))) continue;
                String targetHost = lower(target.getHost());
                boolean sameHost = host.equals(targetHost)
                        || (isLoopback(host) && isLoopback(targetHost) && scheme.equals("http"));
                if (!sameHost) continue;
                if (port != effectivePort(target.getScheme(), target.getPort())) continue;
                String targetPath = target.getPath() == null || target.getPath().isEmpty() ? "/" : target.getPath();
                if (targetPath.equals("/") || targetPath.equals("/*") || path.equals(targetPath)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static String lower(String text) {
        return text == null ? "" : text.toLowerCase(Locale.ROOT);
    }

    private boolean openPopupTarget(String target) {
        if (target == null || target.isEmpty()) return false;
        if (target.startsWith("http://") || target.startsWith("https://")) {
            if (webView != null) webView.loadUrl(target);
        } else if (captureCallback) {
            resolveCallback(target);
        }
        return true;
    }

    private static int effectivePort(String scheme, int port) {
        if (port > 0) return port;
        if ("https".equalsIgnoreCase(scheme)) return 443;
        if ("http".equalsIgnoreCase(scheme)) return 80;
        return -1;
    }

    private static boolean isLoopback(String host) {
        return "127.0.0.1".equals(host) || "localhost".equals(host) || "::1".equals(host) || "[::1]".equals(host);
    }

    private boolean isLoopbackCallback(Uri uri, String rawUrl) {
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if ("[::1]".equals(host)) host = "::1";
        if (!isLoopback(host)) return false;
        String query = uri.getEncodedQuery() == null ? "" : uri.getEncodedQuery();
        String fragment = uri.getFragment() == null ? "" : uri.getFragment();
        int queryStart = fragment.indexOf('?');
        String fragmentQuery = queryStart >= 0 ? fragment.substring(queryStart + 1) : "";
        if (hasAuthKey(query) || hasAuthKey(fragmentQuery)) return true;
        String path = uri.getPath() == null ? "" : uri.getPath();
        return path.matches("(?i).*(callback|auth/callback).*");
    }

    private static boolean hasAuthKey(String query) {
        if (query == null || query.isEmpty()) return false;
        for (String part : query.split("&")) {
            int eq = part.indexOf('=');
            String key = eq > 0 ? part.substring(0, eq) : part;
            for (String auth : AUTH_QUERY_KEYS) {
                if (auth.equals(key)) return true;
            }
        }
        return false;
    }

    private void resolveCallback(String rawUrl) {
        if (finished) return;
        JSObject result = new JSObject();
        result.put("ok", true);
        result.put("kind", "callback");
        result.put("url", rawUrl);
        finish(result, null);
    }

    private void submitCookies() {
        if (finished) return;
        if (allowedHosts.isEmpty()) {
            finishWithError("当前登录流程没有声明可读取的 Cookie 域", true);
            return;
        }
        try {
            CookieManager manager = CookieManager.getInstance();
            Set<String> seen = new HashSet<>();
            JSONArray cookies = new JSONArray();
            List<String> headerParts = new ArrayList<>();
            Set<String> headerNames = new HashSet<>();
            List<String> urls = new ArrayList<>();
            String current = webView == null ? null : webView.getUrl();
            if (current != null && (current.startsWith("http://") || current.startsWith("https://"))) urls.add(current);
            for (String host : allowedHosts) urls.add("https://" + host + "/");
            for (String probe : urls) {
                String header = manager.getCookie(probe);
                if (header == null || header.isEmpty()) continue;
                String probeHost = Uri.parse(probe).getHost() == null ? "" : Uri.parse(probe).getHost().toLowerCase(Locale.ROOT);
                for (String part : header.split(";")) {
                    String piece = part.trim();
                    int eq = piece.indexOf('=');
                    if (eq <= 0) continue;
                    String name = piece.substring(0, eq).trim();
                    String value = piece.substring(eq + 1).trim();
                    if (name.isEmpty() || value.isEmpty()) continue;
                    String key = name + "|" + value;
                    if (!seen.add(key)) continue;
                    JSObject row = new JSObject();
                    row.put("name", name);
                    row.put("value", value);
                    row.put("domain", probeHost);
                    row.put("path", "/");
                    row.put("secure", probe.startsWith("https://"));
                    row.put("httpOnly", false);
                    cookies.put(row);
                    if (headerNames.add(name)) headerParts.add(name + "=" + value);
                }
            }
            if (cookies.length() == 0) {
                finishWithError("还没有读取到登录 Cookie，请在页面内完成登录后再点「完成登录」", true);
                return;
            }
            JSObject result = new JSObject();
            result.put("ok", true);
            result.put("kind", "cookie");
            result.put("cookie", TextUtils.join("; ", headerParts));
            result.put("cookies", cookies);
            result.put("url", current == null ? "" : current);
            finish(result, null);
        } catch (Exception e) {
            finishWithError("读取登录 Cookie 失败：" + e.getMessage(), true);
        }
    }

    private String originOf(String rawUrl) {
        try {
            Uri uri = Uri.parse(rawUrl);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
            int port = uri.getPort();
            if (!scheme.equals("https") || host.isEmpty()) return "";
            return scheme + "://" + host + (port > 0 && port != 443 ? ":" + port : "");
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * 只读插件声明 key 的 localStorage 值，并且要求当前 WebView 恰好停留在同一 HTTPS origin。
     * 用 evaluateJavascript 在当前页面内取值，不注入任何常驻脚本或 bridge。
     */
    private void submitStorage() {
        if (finished) return;
        final String expectedOrigin = originOf(webView == null ? null : webView.getUrl());
        if (storageKeys.isEmpty() || allowedOrigin.isEmpty() || !allowedOrigin.equals(expectedOrigin)) {
            finishWithError("当前登录流程没有声明可读取的页面存储", true);
            return;
        }
        if (webView == null) {
            finishWithError("登录窗口已关闭，请重新发起登录", true);
            return;
        }
        String current = webView.getUrl();
        if (current == null) {
            finishWithError("当前页面不是指定的登录页，请返回登录页完成登录后再试", true);
            return;
        }
        StringBuilder js = new StringBuilder("(function(){try{var k=");
        js.append(new JSONArray(storageKeys).toString());
        js.append(";var r={};for(var i=0;i<k.length;i++){var v=window.localStorage.getItem(k[i]);if(typeof v==='string'&&v.length<=16384)r[k[i]]=v;}return JSON.stringify(r);}catch(e){return '';}})()");
        final String evalOrigin = allowedOrigin;
        webView.evaluateJavascript(js.toString(), value -> {
            if (finished) return;
            // 脚本异步执行期间页面可能已跳转；回到主线程后再确认当前页面仍是同一 HTTPS origin。
            String nowUrl = webView == null ? null : webView.getUrl();
            if (nowUrl == null || !originOf(nowUrl).equals(evalOrigin)) {
                finishWithError("当前页面不是指定的登录页，请返回登录页完成登录后再试", true);
                return;
            }
            try {
                if (value == null || value.length() < 3 || value.equals("null") || value.equals("\"\"")) {
                    finishWithError("还没有读取到登录凭据，请在页面内完成登录后再点「完成登录」", true);
                    return;
                }
                // evaluateJavascript 返回值是 JSON 字符串字面量，需先解一次得到 {key:value}。
                String json = value;
                if (json.startsWith("\"") && json.endsWith("\"")) {
                    // 标准 JSON 解析器解码 evaluateJavascript 的字符串返回值，避免 token 含转义符时被破坏。
                    json = new JSONArray("[" + json + "]").optString(0);
                }
                JSONObject obj = new JSONObject(json);
                JSObject values = new JSObject();
                for (String key : storageKeys) {
                if (obj.has(key) && !obj.isNull(key)) values.put(key, obj.optString(key));
                }
                if (values.length() == 0) {
                    finishWithError("还没有读取到登录凭据，请在页面内完成登录后再点「完成登录」", true);
                    return;
                }
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("kind", "localStorage");
                result.put("origin", expectedOrigin);
                result.put("localStorage", values);
                result.put("url", current);
                finish(result, null);
            } catch (Exception e) {
                finishWithError("读取登录凭据失败，请重试或重新发起登录", true);
            }
        });
    }

    private void finishWithError(String message, boolean isReject) {
        finish(null, message == null ? "登录失败" : message);
    }

    private void finish(JSObject result, String error) {
        if (finished) return;
        finished = true;
        final JSObject finalResult = result;
        final String finalError = error;
        getActivity().runOnUiThread(() -> {
            PluginCall call = activeCall;
            if (handler != null) handler.removeCallbacksAndMessages(null);
            try {
                if (webView != null) {
                    webView.stopLoading();
                    webView.destroy();
                }
            } catch (Exception ignored) {
            }
            try {
                if (dialog != null) dialog.dismiss();
            } catch (Exception ignored) {
            }
            // 仅 Cookie 型登录清理；localStorage 登录不能清掉主 App 的 Capacitor Cookie。
            boolean clearCookies = captureCookies;
            resetState();
            if (clearCookies) {
                try {
                    CookieManager.getInstance().removeAllCookies(null);
                    CookieManager.getInstance().flush();
                } catch (Exception ignored) {
                }
            }
            if (call != null) {
                if (finalError != null) call.reject(finalError);
                else call.resolve(finalResult);
            }
        });
    }

    private void resetState() {
        handler = null;
        webView = null;
        dialog = null;
        activeCall = null;
        finished = false;
        allowedHosts = new ArrayList<>();
        callbackTargets = new ArrayList<>();
        captureCookies = false;
        captureCallback = true;
        captureStorage = false;
        storageKeys = new ArrayList<>();
        allowedOrigin = "";
        lastError = "";
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        if (finished) {
            call.resolve();
            return;
        }
        finishWithError("已取消登录", true);
        call.resolve();
    }
}
