// SPDX-License-Identifier: AGPL-3.0-only
// A2A-IOS-UPDATE-FIX: 下载 OEM IPA 到应用私有目录，计算并核对 SHA-256 后仅通过系统分享/文件处理。
// 未签名 IPA 不能调用安装 API，分享给 AltStore/SideStore 等应用由用户自行安装。
// A2A-UPDATE-MIRROR-FIX: 下载前并发探测「直连 + 公共 GitHub 加速镜像」，谁先给出有效 206 就用谁。
// 镜像只改变「从哪里取字节」：可信地址仍是 github.com/hf805864818/Aggregate-api/releases/download/...，
// 下载完成后仍校验大小与 SHA-256；重定向仅放行 GitHub 资产域名与镜像域名。
import Foundation
import UIKit
import CryptoKit
import Capacitor

private final class ProbeState {
    private let lock = NSLock()
    private var finished = false
    /// 返回 true 表示本次调用方是「第一个」完成的，可以执行收尾；之后所有调用都返回 false。
    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if finished { return false }
        finished = true
        return true
    }
}

private final class AssetRedirectGuard: NSObject, URLSessionTaskDelegate {
    private let allowMirror: Bool
    init(allowMirror: Bool) { self.allowMirror = allowMirror }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, let host = url.host?.lowercased(), url.scheme?.lowercased() == "https" else {
            completionHandler(nil); return
        }
        let allowedHosts = ["github.com", "objects.githubusercontent.com",
                            "release-assets.githubusercontent.com", "github-releases.githubusercontent.com"]
        if allowedHosts.contains(host) || (allowMirror && IosUpdaterPlugin.isMirrorHost(host)) {
            completionHandler(request)
        } else {
            completionHandler(nil)
        }
    }
}

@objc(IosUpdaterPlugin)
public class IosUpdaterPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "IosUpdaterPlugin"
    public let jsName = "IosUpdater"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "download", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloaded", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    private var task: URLSessionDownloadTask?
    private let queue = DispatchQueue(label: "cn.agent2api.ios-updater")

    /** 公共 GitHub 加速镜像前缀。顺序无意义（并发探测，先到先用）。 */
    static let mirrors = ["https://ghfast.top/", "https://gh-proxy.com/", "https://gh-proxy.org/", "https://ghproxy.net/"]
    private static let probeTotalSeconds: TimeInterval = 6
    private static let probeAttemptSeconds: TimeInterval = 5

    static func isMirrorHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        return mirrors.contains { URL(string: $0)?.host?.lowercased() == lower }
    }

    /// 地址是否为「镜像前缀 + 可信 OEM GitHub 地址」的改写形态。
    static func isMirrorURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.fragment == nil, url.query == nil else { return false }
        if let port = url.port, port != 443 { return false }
        guard let host = url.host, isMirrorHost(host) else { return false }
        let path = url.path
        guard path.hasPrefix("/"), let inner = URL(string: String(path.dropFirst())) else { return false }
        return inner.scheme?.lowercased() == "https" && inner.host?.lowercased() == "github.com"
    }

    private func resolve(_ call: CAPPluginCall, _ value: [String: Any]) { DispatchQueue.main.async { call.resolve(value) } }
    private func reject(_ call: CAPPluginCall, _ message: String) { DispatchQueue.main.async { call.reject(message) } }

    private func fileURL() -> URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("updates", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("Agent2API-update.ipa")
    }

    @objc func downloaded(_ call: CAPPluginCall) {
        let url = fileURL()
        let exists = FileManager.default.fileExists(atPath: url.path)
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        call.resolve(["exists": exists, "size": exists ? size : 0])
    }

    @objc func cancel(_ call: CAPPluginCall) { task?.cancel(); task = nil; call.resolve() }

    private func validURL(_ raw: String) -> Bool {
        guard let u = URL(string: raw), u.scheme?.lowercased() == "https", u.host?.lowercased() == "github.com",
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil else { return false }
        let p = u.path
        let prefix = "/hf805864818/Aggregate-api/releases/download/oem-v"
        guard p.hasPrefix(prefix) else { return false }
        let rest = String(p.dropFirst(prefix.count))
        let parts = rest.split(separator: "/", maxSplits: 1).map(String.init)
        guard parts.count == 2, parts[0].range(of: "^[0-9.]+-oem\\.[0-9]+$", options: .regularExpression) != nil else { return false }
        return parts[1] == "Agent2API-" + parts[0] + ".ipa"
    }

    /// 并发探测「直连 + 全部镜像」，回调最先给出有效 206 的通道；全部失败时回调原可信地址。
    private func pickFastestMirror(for trusted: URL, completion: @escaping (URL) -> Void) {
        var candidates: [URL] = []
        for mirror in Self.mirrors {
            if let u = URL(string: mirror + trusted.absoluteString), u.scheme?.lowercased() == "https" {
                candidates.append(u)
            }
        }
        // 直连始终参与竞速：网络好时它往往最快，而且不依赖第三方。
        candidates.append(trusted)
        let state = ProbeState()
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = Self.probeAttemptSeconds
        config.timeoutIntervalForResource = Self.probeTotalSeconds
        let session = URLSession(configuration: config)
        let group = DispatchGroup()
        for candidate in candidates {
            var request = URLRequest(url: candidate)
            request.httpMethod = "GET"
            // 只取 1 个字节：确认链路通、且镜像真的在转发目标文件（206），几乎不耗流量。
            request.setValue("bytes=0-0", forHTTPHeaderField: "Range")
            request.setValue("agent2api-mobile", forHTTPHeaderField: "User-Agent")
            request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
            group.enter()
            let probe = session.dataTask(with: request) { _, response, _ in
                defer { group.leave() }
                if let http = response as? HTTPURLResponse, http.statusCode == 206, state.claim() {
                    session.invalidateAndCancel()
                    completion(candidate)
                }
            }
            probe.resume()
        }
        group.notify(queue: .global()) {
            if state.claim() {
                session.invalidateAndCancel()
                completion(trusted)
            }
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + Self.probeTotalSeconds) {
            if state.claim() {
                session.invalidateAndCancel()
                completion(trusted)
            }
        }
    }

    @objc func download(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), validURL(raw), let trusted = URL(string: raw),
              let digest = call.getString("sha256"), digest.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil,
              let expectedSize = call.getDouble("size"), expectedSize > 0, expectedSize <= 600 * 1024 * 1024 else {
            self.reject(call, "OEM IPA 地址、大小或 SHA-256 无效"); return
        }
        task?.cancel()
        pickFastestMirror(for: trusted) { [weak self] chosen in
            self?.startDownload(call, url: chosen, trusted: trusted, digest: digest, expectedSize: expectedSize)
        }
    }

    private func startDownload(_ call: CAPPluginCall, url: URL, trusted: URL, digest: String, expectedSize: Double) {
        let viaMirror = url != trusted
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 600
        let redirectGuard = AssetRedirectGuard(allowMirror: viaMirror || IosUpdaterPlugin.isMirrorURL(trusted))
        let session = URLSession(configuration: config, delegate: redirectGuard, delegateQueue: nil)
        let request = URLRequest(url: url)
        let download = session.downloadTask(with: request) { [weak self] tempURL, response, error in
            session.invalidateAndCancel()
            guard let self else { return }
            self.task = nil
            if let error { self.reject(call, "下载失败：\(error.localizedDescription)"); return }
            guard let tempURL, let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                self.reject(call, "OEM IPA 下载失败，请检查网络或稍后重试"); return
            }
            self.queue.async {
                defer { try? FileManager.default.removeItem(at: tempURL) }
                do {
                    let values = try tempURL.resourceValues(forKeys: [.fileSizeKey])
                    let actualSize = Int64(values.fileSize ?? 0)
                    guard actualSize > 0, actualSize == Int64(expectedSize) else { self.reject(call, "IPA 大小与 Release 不一致，已拒绝保存"); return }
                    let handle = try FileHandle(forReadingFrom: tempURL)
                    defer { try? handle.close() }
                    var hasher = SHA256()
                    while true {
                        let data = try handle.read(upToCount: 1024 * 1024) ?? Data()
                        if data.isEmpty { break }
                        hasher.update(data: data)
                    }
                    let actual = hasher.finalize().map { String(format: "%02x", $0) }.joined()
                    guard actual == digest.lowercased() else { self.reject(call, "IPA SHA-256 与可信发布校验值不一致，已拒绝保存"); return }
                    let dest = self.fileURL()
                    try? FileManager.default.removeItem(at: dest)
                    try FileManager.default.moveItem(at: tempURL, to: dest)
                    self.resolve(call, ["path": dest.path, "size": actualSize, "sha256": actual])
                } catch { self.reject(call, "无法保存校验后的 IPA：\(error.localizedDescription)") }
            }
        }
        self.task = download
        download.resume()
    }

    @objc func share(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, FileManager.default.fileExists(atPath: self.fileURL().path),
                  let root = self.bridge?.viewController else { call.reject("没有已校验的 IPA"); return }
            let picker = UIActivityViewController(activityItems: [self.fileURL()], applicationActivities: nil)
            if let popover = picker.popoverPresentationController { popover.sourceView = root.view }
            root.present(picker, animated: true) { call.resolve() }
        }
    }
}
