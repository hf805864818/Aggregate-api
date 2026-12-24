// SPDX-License-Identifier: AGPL-3.0-only
//
// MobileBrowserLoginPlugin.swift — 手机端通用登录 WebView（iOS 侧）
//
// 一个原生容器同时支持两种宿主登录协议：
//   1. 回调型（captureCookies=false）：打开宿主 login.start 返回的授权页，拦截
//      http://127.0.0.1:端口 回环回调与自定义协议回调，把完整 URL 交回 JS；
//   2. Cookie 型（captureCookies=true）：打开官方登录页，用户完成后点「完成登录」，
//      只读取 allowedHosts 声明的域内 Cookie 并回传。
//
// 使用 nonPersistent 数据存储隔离每次登录；不向页面注入脚本，不把 Cookie 暴露给页面 JS。

import Foundation
import UIKit
import WebKit
import Capacitor

enum MobileBrowserLoginError: Error {
    case failed(String)
}

@objc(MobileBrowserLoginPlugin)
public class MobileBrowserLoginPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MobileBrowserLoginPlugin"
    public let jsName = "MobileBrowserLogin"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openAuth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private var controller: BrowserLoginViewController?

    @objc func openAuth(_ call: CAPPluginCall) {
        guard let rawURL = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: rawURL), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            call.reject("登录地址无效")
            return
        }
        let hosts = (call.getArray("allowedHosts") as? [String] ?? []).map { normalizeHost($0) }.filter { !$0.isEmpty }
        let targets = (call.getArray("callbackTargets") as? [String] ?? []).compactMap { URL(string: $0) }
        let captureCookies = call.getBool("captureCookies") ?? false
        let captureCallback = call.getBool("captureCallback") ?? true
        // A2A-MOBILE-AUTH-PLUGIN-FIX：受控 localStorage 捕获，仅 HTTPS 精确 origin 和声明 key；
        // 点击「完成登录」时按当前 URL 校验后读取，不向页面注入任何常驻脚本或 bridge。
        let captureStorage = call.getBool("captureStorage") ?? false
        let storageKeys = Array((call.getArray("storageKeys") as? [String] ?? [])
            .filter { $0.range(of: "^[A-Za-z0-9_.-]{1,64}$", options: .regularExpression) != nil }
            .reduce(into: [String]()) { acc, key in if !acc.contains(key) { acc.append(key) } }
            .prefix(16))
        let timeoutMs = max(30_000, min(call.getInt("timeoutMs") ?? 300_000, 15 * 60_000))
        DispatchQueue.main.async(execute: {
            if self.controller != nil { call.reject("已有登录窗口在打开"); return }
            guard let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("当前无法打开登录窗口，请关闭其它窗口后重试")
                return
            }
            let vc = BrowserLoginViewController(
                url: url,
                allowedHosts: hosts,
                callbackTargets: targets,
                captureCookies: captureCookies,
                captureCallback: captureCallback,
                captureStorage: captureStorage,
                storageKeys: storageKeys,
                timeoutMs: timeoutMs
            ) { result in
                self.controller = nil
                switch result {
                case .success(let payload):
                    call.resolve(payload)
                case .failure(let err):
                    let message: String
                    if case .failed(let m) = err { message = m } else { message = "登录失败" }
                    call.reject(message)
                }
            }
            self.controller = vc
            vc.modalPresentationStyle = .fullScreen
            presenter.present(vc, animated: true)
        })
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async(execute: {
            self.controller?.finish(.failure(.failed("已取消登录")))
            call.resolve()
        })
    }
}

private func normalizeHost(_ raw: String) -> String {
    var host = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    while host.hasPrefix("*.") || host.hasPrefix(".") {
        guard let dot = host.firstIndex(of: ".") else { return "" }
        host = String(host[host.index(after: dot)...])
    }
    while host.hasSuffix(".") { host.removeLast() }
    if host.contains("/") || host.contains(" ") { return "" }
    return host
}

final class BrowserLoginViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let startURL: URL
    private let allowedHosts: [String]
    private let callbackTargets: [URL]
    private let captureCookies: Bool
    private let captureCallback: Bool
    private let captureStorage: Bool
    private let storageKeys: [String]
    private let timeoutMs: Int
    private let completion: (Result<[String: Any], MobileBrowserLoginError>) -> Void
    private var webView: WKWebView!
    private var timer: Timer?
    private var startedAt = Date()
    private var finished = false
    private let titleLabel = UILabel()
    private let doneButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)

    private static let loopbackHosts: Set<String> = ["127.0.0.1", "localhost", "::1", "[::1]"]
    private static let authQueryKeys: Set<String> = ["code", "authorization_code", "state", "error", "error_description"]

    init(
        url: URL,
        allowedHosts: [String],
        callbackTargets: [URL],
        captureCookies: Bool,
        captureCallback: Bool,
        captureStorage: Bool = false,
        storageKeys: [String] = [],
        timeoutMs: Int,
        completion: @escaping (Result<[String: Any], MobileBrowserLoginError>) -> Void
    ) {
        self.startURL = url
        self.allowedHosts = allowedHosts
        self.callbackTargets = callbackTargets
        self.captureCookies = captureCookies
        self.captureCallback = captureCallback
        self.captureStorage = captureStorage
        self.storageKeys = storageKeys
        self.timeoutMs = timeoutMs
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let bar = UIStackView()
        bar.axis = .horizontal
        bar.alignment = .center
        bar.spacing = 8
        bar.translatesAutoresizingMaskIntoConstraints = false
        // A2A-MOBILE-AUTH-CLOSE-GUARD-FIX：回调型登录需要等待页面自动 redirect_uri；
        // 顶栏不能写成“关闭”让用户误以为关闭即提交。回调型没有 Cookie/localStorage 授权，
        // 因此只提供“取消登录”，并在确认后明确丢弃本次页面会话。
        let manualCapture = captureCookies || captureStorage
        titleLabel.text = manualCapture ? "登录完成后点右侧「完成登录」" : "登录后自动返回；未返回可取消"
        titleLabel.font = .systemFont(ofSize: 13)
        titleLabel.textColor = .secondaryLabel
        titleLabel.numberOfLines = 2
        bar.addArrangedSubview(titleLabel)
        bar.addArrangedSubview(doneButton)
        bar.addArrangedSubview(closeButton)
        doneButton.setTitle("完成登录", for: .normal)
        doneButton.titleLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
        doneButton.addTarget(self, action: #selector(doneTapped), for: .touchUpInside)
        doneButton.isHidden = !manualCapture
        closeButton.setTitle(manualCapture ? "关闭" : "取消登录", for: .normal)
        closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        view.addSubview(bar)

        let config = WKWebViewConfiguration()
        // 每次登录使用独立内存 Cookie/存储，结束即丢弃，避免多账号串号。
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 6),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
            webView.topAnchor.constraint(equalTo: bar.bottomAnchor, constant: 6),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        webView.load(URLRequest(url: startURL))
        startedAt = Date()
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self = self, !self.finished else { return }
            if Date().timeIntervalSince(self.startedAt) * 1000 > Double(self.timeoutMs) {
                self.finish(.failure(.failed("登录超时，请重试")))
            }
        }
    }

    @objc private func doneTapped() {
        if captureStorage { submitStorage() }
        else { submitCookies() }
    }

    /// A2A-MOBILE-AUTH-PLUGIN-FIX：只读取声明的 localStorage key；要求当前页面仍为
    /// 与 startURL 相同的 HTTPS origin。调用前不修改页面内容，不注入 bridge。
    private func submitStorage() {
        if finished { return }
        guard !storageKeys.isEmpty, let expectedOrigin = httpsOrigin(startURL) else {
            finish(.failure(.failed("当前登录流程没有声明可读取的页面存储")))
            return
        }
        guard let current = webView?.url, httpsOrigin(current) == expectedOrigin else {
            finish(.failure(.failed("当前页面不是指定的登录页，请返回登录页完成登录后再试")))
            return
        }
        let keysJSON = (try? JSONSerialization.data(withJSONObject: storageKeys))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        let script = "(function(){try{var k=\(keysJSON);var r={};for(var i=0;i<k.length;i++){var v=window.localStorage.getItem(k[i]);if(typeof v==='string'&&v.length<=16384)r[k[i]]=v;}return JSON.stringify(r);}catch(e){return '';}})()"
        webView?.evaluateJavaScript(script) { [weak self] value, _ in
            guard let self = self, !self.finished else { return }
            // 脚本异步执行期间页面可能已重定向；回调后再以当前 URL 校验同一 HTTPS origin。
            guard self.httpsOrigin(self.webView?.url) == expectedOrigin else {
                self.finish(.failure(.failed("当前页面不是指定的登录页，请返回登录页完成登录后再试")))
                return
            }
            guard let text = value as? String, !text.isEmpty,
                  let data = text.data(using: .utf8),
                  let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                self.finish(.failure(.failed("还没有读取到登录凭据，请在页面内完成登录后再点「完成登录」")))
                return
            }
            var picked: [String: String] = [:]
            for key in self.storageKeys {
                if let raw = parsed[key] as? String, !raw.isEmpty { picked[key] = raw }
            }
            if picked.isEmpty {
                self.finish(.failure(.failed("还没有读取到登录凭据，请在页面内完成登录后再点「完成登录」")))
                return
            }
            self.finish(.success([
                "ok": true,
                "kind": "localStorage",
                "origin": expectedOrigin,
                "localStorage": picked,
                "url": current.absoluteString,
            ]))
        }
    }

    private func httpsOrigin(_ url: URL?) -> String? {
        guard let url = url, url.scheme?.lowercased() == "https", let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        // 与 JS URL.origin 一致：省略默认 443 端口。
        let port = url.port.flatMap { $0 == 443 ? nil : ":" + String($0) } ?? ""
        return "https://" + host + port
    }

    @objc private func closeTapped() {
        // A2A-MOBILE-AUTH-CLOSE-GUARD-FIX：用户已看到网站登录成功时，直接点关闭会取消
        // 整轮授权且页面显示成功并不会自动等于网关已有凭证。回调型关闭前必须二次确认，
        // 手工完成型保留直接关闭（取消语义不变）。
        if captureCookies || captureStorage {
            finish(.failure(.failed("已取消登录")))
            return
        }
        let alert = UIAlertController(
            title: "取消登录？",
            message: "当前页面尚未把授权回调交给 App。关闭会取消本次登录，不会保存刚才的网站登录状态；请在网页里继续完成授权，等待自动返回 App。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "继续登录", style: .cancel, handler: nil))
        alert.addAction(UIAlertAction(title: "取消登录", style: .destructive) { [weak self] _ in
            self?.finish(.failure(.failed("已取消登录")))
        })
        present(alert, animated: true)
    }

    // MARK: - Navigation policy

    private func isLoopbackHost(_ host: String) -> Bool {
        return BrowserLoginViewController.loopbackHosts.contains(host.lowercased())
    }

    private func effectivePort(_ url: URL) -> Int {
        if let port = url.port { return port }
        switch url.scheme?.lowercased() {
        case "https": return 443
        case "http": return 80
        default: return -1
        }
    }

    private func queryKeys(_ url: URL) -> Set<String> {
        var keys = Set<String>()
        if let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems {
            for item in items { keys.insert(item.name.lowercased()) }
        }
        if let fragment = url.fragment, let range = fragment.range(of: "?") {
            let query = String(fragment[range.upperBound...])
            if let items = URLComponents(string: "https://placeholder.local/?" + query)?.queryItems {
                for item in items { keys.insert(item.name.lowercased()) }
            }
        }
        return keys
    }

    private func matchesTarget(_ url: URL, _ target: URL) -> Bool {
        let scheme = url.scheme?.lowercased() ?? ""
        guard scheme == target.scheme?.lowercased() else { return false }
        let host = url.host?.lowercased() ?? ""
        let targetHost = target.host?.lowercased() ?? ""
        let sameHost = host == targetHost || (scheme == "http" && isLoopbackHost(host) && isLoopbackHost(targetHost))
        guard sameHost else { return false }
        guard effectivePort(url) == effectivePort(target) else { return false }
        let targetPath = target.path.isEmpty ? "/" : target.path
        if targetPath == "/" || targetPath == "/*" { return true }
        return (url.path.isEmpty ? "/" : url.path) == targetPath
    }

    private func isCallback(_ url: URL) -> Bool {
        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "javascript", "data", "blob", "file"].contains(scheme) { return false }
        if scheme != "http" && scheme != "https" { return true }
        for target in callbackTargets where matchesTarget(url, target) { return true }
        // 没有登记回调目标时才用回环特征兜底；登记了目标就只认目标端口/路径。
        if !callbackTargets.isEmpty { return false }
        let host = url.host?.lowercased() ?? ""
        if isLoopbackHost(host) {
            let keys = queryKeys(url)
            if !keys.isDisjoint(with: BrowserLoginViewController.authQueryKeys) { return true }
            let path = url.path.lowercased()
            if path.contains("callback") || path.contains("auth/callback") { return true }
        }
        return false
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if url == startURL {
            decisionHandler(.allow)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "javascript" || scheme == "data" || scheme == "blob" || scheme == "file" {
            decisionHandler(.allow)
            return
        }
        if scheme != "http" && scheme != "https" {
            // 自定义协议（office-raccoon://、orcaterm:// 等）：回调型流程交回 JS，其它忽略。
            decisionHandler(.cancel)
            if captureCallback { resolveCallback(url) }
            return
        }
        if captureCallback && isCallback(url) {
            decisionHandler(.cancel)
            resolveCallback(url)
            return
        }
        decisionHandler(.allow)
    }

    // window.open / target=_blank：在当前窗口加载以保留登录态与回调拦截。
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }

    // MARK: - Results

    private func resolveCallback(_ url: URL) {
        finish(.success(["ok": true, "kind": "callback", "url": url.absoluteString]))
    }

    private func hostMatchesAllowed(_ domain: String, allowed: [String]) -> Bool {
        var host = domain.lowercased()
        while host.hasPrefix(".") { host.removeFirst() }
        while host.hasSuffix(".") { host.removeLast() }
        if host.isEmpty { return false }
        return allowed.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    private func submitCookies() {
        if finished { return }
        if allowedHosts.isEmpty {
            finish(.failure(.failed("当前登录流程没有声明可读取的 Cookie 域")))
            return
        }
        let store = webView.configuration.websiteDataStore.httpCookieStore
        store.getAllCookies { [weak self] cookies in
            guard let self = self, !self.finished else { return }
            let now = Int(Date().timeIntervalSince1970)
            var filtered: [(HTTPCookie, String)] = []
            for cookie in cookies {
                let domain = cookie.domain.lowercased()
                guard self.hostMatchesAllowed(domain, allowed: self.allowedHosts) else { continue }
                if cookie.isExpired(at: now) { continue }
                if cookie.value.count > 8192 { continue }
                filtered.append((cookie, domain))
            }
            // 同名 Cookie 按域名更具体者优先（先长后短）。
            filtered.sort { $0.1.count > $1.1.count }
            var seen = Set<String>()
            var headerParts: [String] = []
            var rows: [[String: Any]] = []
            var total = 0
            for (cookie, domain) in filtered {
                var row: [String: Any] = [
                    "name": cookie.name,
                    "value": cookie.value,
                    "domain": domain,
                    "path": cookie.path.isEmpty ? "/" : cookie.path,
                    "secure": cookie.isSecure,
                    "httpOnly": cookie.isHTTPOnly,
                ]
                if let expires = cookie.expiresDate {
                    row["expiresAt"] = Int(expires.timeIntervalSince1970)
                }
                rows.append(row)
                if seen.contains(cookie.name) { continue }
                if cookie.value.contains(";") || cookie.value.contains("\r") || cookie.value.contains("\n") { continue }
                let part = "\(cookie.name)=\(cookie.value)"
                total += part.count + 2
                if total > 48 * 1024 { break }
                seen.insert(cookie.name)
                headerParts.append(part)
            }
            if rows.isEmpty {
                DispatchQueue.main.async {
                    self.finish(.failure(.failed("还没有读取到登录 Cookie，请在页面内完成登录后再点「完成登录」")))
                }
                return
            }
            let header = headerParts.joined(separator: "; ")
            let current = self.webView.url?.absoluteString ?? ""
            DispatchQueue.main.async {
                self.finish(.success([
                    "ok": true,
                    "kind": "cookie",
                    "cookie": header,
                    "cookies": rows,
                    "url": current,
                ]))
            }
        }
    }

    func finish(_ result: Result<[String: Any], MobileBrowserLoginError>) {
        if finished { return }
        finished = true
        timer?.invalidate()
        timer = nil
        let store = webView?.configuration.websiteDataStore
        store?.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        let done = {
            self.dismiss(animated: true) { self.completion(result) }
        }
        if Thread.isMainThread { done() } else { DispatchQueue.main.async(execute: done) }
    }
}

private extension HTTPCookie {
    func isExpired(at timestamp: Int) -> Bool {
        guard let expires = expiresDate else { return false }
        return Int(expires.timeIntervalSince1970) <= timestamp
    }
}
