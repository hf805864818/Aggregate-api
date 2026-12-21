// SPDX-License-Identifier: AGPL-3.0-only
//
// MobileBrowserLoginPlugin.swift — 手机端内嵌浏览器登录（方案 2）
//
// 给「插件自启电脑浏览器（browserMode: plugin）」的 Cookie 型插件在手机上完成登录：
//   1. 用 App 内 WKWebView 打开插件登录页（MaaS / KukuAI 等）；
//   2. 用户在窗口内完成账密/短信/扫码登录；
//   3. 原生侧用 WKHTTPCookieStore 轮询捕获登录 Cookie，命中判定后 resolve { ok, cookie }；
//   4. JS 把 cookie 作为「粘贴 Cookie」提交给网关，插件照常走自己的 Cookie 登录路径。
//
// 只读 Cookie，不改写页面、不注入脚本。WKWebView 使用默认共享数据存储（与 Safari 隔离）。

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
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private var controller: BrowserLoginViewController?

    @objc func login(_ call: CAPPluginCall) {
        guard let rawURL = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: rawURL), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            call.reject("登录地址无效")
            return
        }
        let hosts = (call.getArray("cookieHosts") as? [String] ?? []).map { $0.lowercased() }
        let required = call.getArray("requiredCookies") as? [String] ?? []
        let timeoutMs = call.getInt("timeoutMs") ?? 300000
        DispatchQueue.main.async(execute: {
            if self.controller != nil { call.reject("已有登录窗口在打开"); return }
            guard let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("当前无法打开登录窗口，请关闭其它窗口后重试")
                return
            }
            let vc = BrowserLoginViewController(url: url, cookieHosts: hosts, requiredCookies: required, timeoutMs: timeoutMs) { result in
                self.controller = nil
                switch result {
                case .success(let cookie):
                    call.resolve(["ok": true, "cookie": cookie])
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

final class BrowserLoginViewController: UIViewController, WKNavigationDelegate {
    private let startURL: URL
    private let cookieHosts: [String]
    private let requiredCookies: [String]
    private let timeoutMs: Int
    private let completion: (Result<String, MobileBrowserLoginError>) -> Void
    private var webView: WKWebView!
    private var timer: Timer?
    private var startedAt = Date()
    private var finished = false
    private var lastError = ""

    init(url: URL, cookieHosts: [String], requiredCookies: [String], timeoutMs: Int, completion: @escaping (Result<String, MobileBrowserLoginError>) -> Void) {
        self.startURL = url
        self.cookieHosts = cookieHosts
        self.requiredCookies = requiredCookies
        self.timeoutMs = timeoutMs
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        let close = UIButton(type: .system)
        close.setTitle("关闭", for: .normal)
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        close.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(close)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            close.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
            close.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 6),
        ])
        // 右上角关闭按钮置于 webView 之上：重新加一次确保层级
        view.bringSubviewToFront(close)
        webView.load(URLRequest(url: startURL))
        startedAt = Date()
        timer = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { [weak self] _ in self?.checkCookies() }
    }

    @objc private func closeTapped() { finish(.failure(.failed("已取消登录"))) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        lastError = error.localizedDescription
    }

    private func checkCookies() {
        guard !finished else { return }
        if Date().timeIntervalSince(startedAt) * 1000 > Double(timeoutMs) {
            finish(.failure(.failed("登录超时，请重试")))
            return
        }
        let store = webView.configuration.websiteDataStore.httpCookieStore
        store.getAllCookies { [weak self] cookies in
            guard let self = self, !self.finished else { return }
            let matched = cookies.filter { cookie in
                let domain = cookie.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
                if self.cookieHosts.isEmpty { return true }
                return self.cookieHosts.contains { host in
                    let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
                    return domain == h || domain.hasSuffix("." + h)
                }
            }
            guard !matched.isEmpty else { return }
            let names = Set(matched.map { $0.name })
            if !self.requiredCookies.isEmpty {
                let ok = self.requiredCookies.allSatisfy { names.contains($0) }
                if !ok { return }
            }
            // 按 Cookie 头格式拼接（name=value; ...），优先级：与登录页同域的排在前面
            let sorted = matched.sorted { $0.domain.count > $1.domain.count }
            let header = sorted.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
            // 等一小会儿让站点可能再写一两个 cookie
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                self?.finish(.success(header))
            }
        }
    }

    func finish(_ result: Result<String, MobileBrowserLoginError>) {
        if finished { return }
        finished = true
        timer?.invalidate()
        timer = nil
        let done = { self.dismiss(animated: true) { self.completion(result) } }
        if Thread.isMainThread { done() } else { DispatchQueue.main.async(execute: done) }
    }
}
