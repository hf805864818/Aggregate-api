package com.agent2api.mobile;

import android.os.SystemClock;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

final class ApkUpdateConnection {
    /**
     * A2A-UPDATE-MIRROR-FIX: OEM 安装包下载的 GitHub 加速镜像。
     *
     * 这些镜像只改变「从哪里取字节」，不改变「什么地址可信」：可信地址仍是
     * github.com/hf805864818/Aggregate-api/releases/download/...，下载完成后
     * 仍按发布记录校验大小与 SHA-256（见 ApkUpdaterPlugin.download）。
     * 顺序无意义 —— 每次下载前并发探测，谁先返回有效 206 就用谁。
     */
    static final String[] GITHUB_MIRRORS = {
        "https://ghfast.top/",
        "https://gh-proxy.com/",
        "https://gh-proxy.org/",
        "https://ghproxy.net/"
    };

    /** 测速整体时间预算（毫秒）；超时仍无候选胜出则回退直连。 */
    private static final long PROBE_TOTAL_MS = 6_000;
    /** 单个候选的探测超时（连接 + 首字节，毫秒）。 */
    private static final int PROBE_PER_ATTEMPT_MS = 5_000;

    static boolean isWebsiteAsset(URL url) {
        if (!"https".equals(url.getProtocol())
            || (url.getPort() != -1 && url.getPort() != 443)
            || url.getUserInfo() != null || url.getRef() != null) {
            return false;
        }
        String host = url.getHost();
        String path = url.getPath();
        boolean signedAssetHost = "objects.githubusercontent.com".equalsIgnoreCase(host)
            || "github-releases.githubusercontent.com".equalsIgnoreCase(host)
            || "release-assets.githubusercontent.com".equalsIgnoreCase(host);
        // 签名 CDN 下载链接必须带查询串；普通来源地址仍禁止 query，防止伪造参数或缓存键。
        if (url.getQuery() != null && !signedAssetHost) return false;
        if ("agent2api.dev".equalsIgnoreCase(host)) return path.startsWith("/downloads/");
        // A2A-UPDATE-FIX: 仅 OEM 仓库的 oem-v* 正式安装包来自 GitHub。
        if ("github.com".equalsIgnoreCase(host)) {
            String prefix = "/hf805864818/Aggregate-api/releases/download/oem-v";
            int tagEnd = path.indexOf('/', prefix.length());
            if (!path.startsWith(prefix) || tagEnd < 0) return false;
            String tag = path.substring(prefix.length(), tagEnd);
            String asset = path.substring(tagEnd + 1);
            return tag.matches("[0-9.]+-oem\\.[0-9]+") && asset.equals("Agent2API-" + tag + ".apk");
        }
        if (signedAssetHost) {
            // GitHub release 的签名 CDN 仅允许其 release-asset 路径（最终仍校验 SHA-256 和大小）。
            return path.startsWith("/github-production-release-asset-");
        }
        if ("cdn.agent2api.dev".equalsIgnoreCase(host)) return path.startsWith("/agent2api/installers/");
        return false;
    }

    /** 当前地址是否为本 fork 的 OEM GitHub Release 安装包（只有这种地址才允许走镜像）。 */
    static boolean isOemGithubAsset(URL url) {
        return "github.com".equalsIgnoreCase(url.getHost())
            && "https".equals(url.getProtocol())
            && isWebsiteAsset(url);
    }

    /** 地址是否为「镜像前缀 + 可信 OEM GitHub 地址」的改写形态。 */
    static boolean isMirrorAsset(URL url) {
        if (!"https".equals(url.getProtocol())
            || (url.getPort() != -1 && url.getPort() != 443)
            || url.getUserInfo() != null || url.getRef() != null || url.getQuery() != null) {
            return false;
        }
        String host = url.getHost();
        for (String mirror : GITHUB_MIRRORS) {
            try {
                if (!new URL(mirror).getHost().equalsIgnoreCase(host)) continue;
            } catch (Exception ignored) {
                continue;
            }
            String path = url.getPath();
            if (path == null || !path.startsWith("/")) return false;
            try {
                URL inner = new URL(path.substring(1));
                return isOemGithubAsset(inner);
            } catch (Exception ignored) {
                return false;
            }
        }
        return false;
    }

    /**
     * 并发探测「直连 + 全部镜像」，返回最先给出有效 206 的通道。
     *
     * - 只认 206：200 的 HTML 落地页、403、超时都算失败；
     * - 所有候选都失败时返回 `trusted`（保持修复前的直连行为与报错）。
     */
    static URL pickFastestMirror(URL trusted, long deadline,
        AtomicBoolean cancelled, Set<HttpURLConnection> connections) {
        List<URL> candidates = new ArrayList<>();
        for (String mirror : GITHUB_MIRRORS) {
            try {
                candidates.add(new URL(mirror + trusted.toString()));
            } catch (Exception ignored) { }
        }
        // 直连始终参与竞速：网络好时它往往最快，而且不依赖第三方。
        candidates.add(trusted);

        ExecutorService pool = Executors.newFixedThreadPool(candidates.size());
        ExecutorCompletionService<URL> completion = new ExecutorCompletionService<>(pool);
        for (final URL candidate : candidates) {
            completion.submit(() -> {
                if (cancelled.get()) return null;
                HttpURLConnection probe = null;
                try {
                    probe = (HttpURLConnection) candidate.openConnection();
                    connections.add(probe);
                    probe.setRequestMethod("GET");
                    probe.setConnectTimeout(PROBE_PER_ATTEMPT_MS);
                    probe.setReadTimeout(PROBE_PER_ATTEMPT_MS);
                    // 跟随 github.com → release-assets.githubusercontent.com 的 302：
                    // 否则直连候选永远只看到 302、被误判为不可用。
                    probe.setInstanceFollowRedirects(true);
                    probe.setRequestProperty("User-Agent", "agent2api-mobile");
                    probe.setRequestProperty("Range", "bytes=0-0");
                    probe.setRequestProperty("Accept", "application/octet-stream");
                    probe.setRequestProperty("Accept-Encoding", "identity");
                    return probe.getResponseCode() == 206 ? candidate : null;
                } catch (Exception error) {
                    return null;
                } finally {
                    if (probe != null) {
                        connections.remove(probe);
                        probe.disconnect();
                    }
                }
            });
        }
        pool.shutdown();
        long probeDeadline = Math.min(deadline, SystemClock.elapsedRealtime() + PROBE_TOTAL_MS);
        URL winner = null;
        try {
            for (int i = 0; i < candidates.size() && winner == null; i++) {
                long remain = probeDeadline - SystemClock.elapsedRealtime();
                if (remain <= 0) break;
                Future<URL> future = completion.poll(remain, TimeUnit.MILLISECONDS);
                if (future == null) break;
                try {
                    URL got = future.get();
                    if (got != null) winner = got;
                } catch (Exception ignored) { }
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } finally {
            pool.shutdownNow();
        }
        return winner != null ? winner : trusted;
    }

    static HttpURLConnection open(String startUrl, long deadline,
        AtomicBoolean cancelled, Set<HttpURLConnection> connections) throws Exception {
        URL target = new URL(startUrl);
        // A2A-UPDATE-MIRROR-FIX: OEM 安装包先并发测速选通道（直连 + 公共镜像）。
        boolean viaMirror = false;
        if (isOemGithubAsset(target)) {
            URL fastest = pickFastestMirror(target, deadline, cancelled, connections);
            if (isMirrorAsset(fastest)) viaMirror = true;
            target = fastest;
        } else if (isMirrorAsset(target)) {
            viaMirror = true;
        }
        for (int hop = 0; hop < 5; hop++) {
            if (cancelled.get() || Thread.currentThread().isInterrupted()) throw new Exception("已取消下载");
            boolean allowedTarget = isWebsiteAsset(target) || isMirrorAsset(target);
            if (!allowedTarget) throw new Exception("更新包只能从 Agent2API 官网或 OEM 仓库下载");
            HttpURLConnection connection = (HttpURLConnection) target.openConnection();
            connections.add(connection);
            try {
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(remaining(deadline));
                connection.setReadTimeout(remaining(deadline));
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("User-Agent", "agent2api-mobile");
                connection.setRequestProperty("Accept", "application/octet-stream");
                connection.setRequestProperty("Accept-Encoding", "identity");
                // 实际下载也带 Range？不带：部分镜像对无 Range 的 GET 走流式转发，兼容更好。
                int status = connection.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = connection.getHeaderField("Location");
                    if (location == null || location.isEmpty()) throw new Exception("重定向缺少 Location");
                    URL next = new URL(target, location);
                    boolean nextAllowed = isWebsiteAsset(next) || (viaMirror && isMirrorAsset(next));
                    if (!nextAllowed) throw new Exception("更新包跳转到未允许的地址");
                    target = next;
                    close(connection, connections);
                    continue;
                }
                connection.setReadTimeout(30_000);
                return connection;
            } catch (Exception error) {
                close(connection, connections);
                throw error;
            }
        }
        throw new Exception("重定向次数过多");
    }

    static int remaining(long deadline) throws Exception {
        long remaining = deadline - SystemClock.elapsedRealtime();
        if (remaining <= 0) throw new Exception("连接官网超时");
        return (int) Math.min(8_000, remaining);
    }

    static void close(HttpURLConnection connection, Set<HttpURLConnection> connections) {
        if (connection == null) return;
        connections.remove(connection);
        connection.disconnect();
    }
}
