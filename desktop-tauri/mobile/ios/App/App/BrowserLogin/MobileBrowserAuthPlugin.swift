// SPDX-License-Identifier: AGPL-3.0-only
// A2A-AUTH-BROWSER-FIX：系统认证会话使用 ASWebAuthenticationSession，授权完成直接回传完整回调 URL。
import UIKit
import AuthenticationServices
import Capacitor

@objc(MobileBrowserAuthPlugin)
public class MobileBrowserAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "MobileBrowserAuthPlugin"
    public let jsName = "MobileBrowserAuth"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)]
    private var session: ASWebAuthenticationSession?
    private var activeCall: CAPPluginCall?

    @objc func open(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let callbackScheme = call.getString("callbackScheme"),
              callbackScheme.range(of: "^[a-z][a-z0-9+.-]*$", options: .regularExpression) != nil else {
            call.reject("系统浏览器授权地址或回调协议无效"); return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self, let vc = self.bridge?.viewController, vc.view.window != nil else { call.reject("系统认证窗口不可用"); return }
            self.session?.cancel()
            self.activeCall = call
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callback, error in
                guard let self else { return }
                self.session = nil
                let current = self.activeCall
                self.activeCall = nil
                if let error {
                    let message = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin ? "系统浏览器授权已取消" : "系统浏览器授权失败：\(error.localizedDescription)"
                    DispatchQueue.main.async { current?.reject(message) }
                    return
                }
                guard let callback, callback.absoluteString.count <= 16384 else { DispatchQueue.main.async { current?.reject("系统浏览器未返回有效回调") }; return }
                DispatchQueue.main.async { current?.resolve(["ok": true, "callbackUrl": callback.absoluteString]) }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.session = session
            if !session.start() {
                self.session = nil
                self.activeCall = nil
                call.reject("系统认证会话无法启动")
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + max(30, min((call.getDouble("timeoutMs") ?? 300000) / 1000, 900))) { [weak self] in
                guard let self, self.activeCall === call else { return }
                self.session?.cancel(); self.session = nil; self.activeCall = nil
                call.reject("系统浏览器授权超时，请重试")
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.session?.cancel(); self?.session = nil
            self?.activeCall?.reject("系统浏览器授权已取消"); self?.activeCall = nil
            call.resolve()
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let vc = bridge?.viewController, let window = vc.view.window { return window }
        return UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? UIWindow()
    }
}
