import UIKit
import WebKit
import Capacitor

// A2A-PLATFORM IOS-WIRE
// 保活档位：UserDefaults 键 `keepAliveMode`，取值 `off` / `audio`。
// 默认 off —— 用户没在设置里选过「音频常驻」时，App 不申请后台音频会话、不占 UIBackgroundModes: audio。
// 写方是 KeepAlivePlugin.setMode（Capacitor → 本文件只读）。
enum KeepAliveMode: String {
    case off
    case audio

    static let defaultsKey = "keepAliveMode"

    /// 读当前档位。空值 / 越界值一律回落 off：宁可不常驻，也不擅自常驻。
    static var current: KeepAliveMode {
        let raw = UserDefaults.standard.string(forKey: KeepAliveMode.defaultsKey) ?? ""
        return KeepAliveMode(rawValue: raw) ?? .off
    }
}

// A2A-PLATFORM KEEPALIVE-IMPL
// watchdog 的入参只在这里解析一次：AppDelegate 冷启动与 KeepAlivePlugin.setMode 两条入口共用，
// 避免同一批键在两处各读一遍、迟早读岔。
enum KeepAliveBootstrap {

    /// 新增键：网关根地址（字符串 URL，例如 http://192.168.1.10:3065）。
    /// watchdog 心跳打 `{gatewayBase}/health?probe=&seq=&bg=&th=&bat=`（KeepAliveWatchdog.swift:222-236）。
    static let gatewayBaseKey = "gatewayBase"

    /// 安装标识。缺失时用 identifierForVendor 兜底并立刻写回，让它下次启动稳定。
    static let installIdKey = "installId"

    /// 读 gatewayBase / installId，缺 installId 就地补齐。
    /// 任一不可得返回 nil —— 调用方据此「只启音频，不启 watchdog」。
    static func resolveGateway() -> (base: URL, installId: String)? {
        let defaults = UserDefaults.standard

        let rawBase = (defaults.string(forKey: gatewayBaseKey) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawBase.isEmpty,
              let base = URL(string: rawBase),
              let scheme = base.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = base.host, !host.isEmpty else {
            return nil
        }

        let stored = (defaults.string(forKey: installIdKey) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !stored.isEmpty {
            return (base, stored)
        }

        // identifierForVendor 在同一 vendor 的 App 全删后仍可能为 nil，拿不到就不启 watchdog。
        guard let vendor = UIDevice.current.identifierForVendor?.uuidString, !vendor.isEmpty else {
            return nil
        }
        defaults.set(vendor, forKey: installIdKey)
        return (base, vendor)
    }

    /// gatewayBase / installId 齐了才启 watchdog；否则什么都不做。
    /// 音频档由调用方按 `keepAliveMode` 处理，本函数不碰 AudioKeeper 的开关语义。
    @discardableResult
    static func startWatchdogIfConfigured(audioEnabled: Bool) -> Bool {
        guard let gateway = resolveGateway() else { return false }
        KeepAliveWatchdog.shared.start(gatewayBase: gateway.base,
                                       installId: gateway.installId,
                                       audioEnabled: audioEnabled)
        return true
    }
}

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        // A2A-PLATFORM IOS-WIRE
        // 冷启动恢复：只有 audio 档才拉起 AudioKeeper。off 档保持完全静默（不 setCategory、
        // 不 setActive），避免「用户没选却后台常驻」。start() 幂等，用户在前台开档后重复调用无副作用。
        let mode = KeepAliveMode.current
        if mode == .audio {
            AudioKeeper.shared.start()
        }
        // A2A-PLATFORM KEEPALIVE-IMPL
        // watchdog 需要 gatewayBase / installId；两个都拿不到时只保留音频常驻，不空转心跳。
        KeepAliveBootstrap.startWatchdogIfConfigured(audioEnabled: mode == .audio)
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
        // A2A-PLATFORM IOS-WIRE
        // 本工程已 scene 化（Info.plist 有 UIApplicationSceneManifest），该回调在 scene 应用里
        // 不会被调用；后台/前台切换统一由 SceneDelegate 处理，这里刻意不重复接线。
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
        // A2A-PLATFORM IOS-WIRE — 同上，scene 应用走 SceneDelegate.sceneWillEnterForeground。
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        // A2A-PLATFORM KEEPALIVE-IMPL
        // 显式指定 scene delegate 类会覆盖 Info.plist 里 UISceneDelegateClassName 的值
        // （Info.plist:86-87 写的是 SceneDelegate）。用子类是为了把根视图换成
        // KeepAliveBridgeViewController，从而拿到 capacitorDidLoad 这个注册点 —— 见下方注释。
        config.delegateClass = KeepAliveSceneDelegate.self
        return config
    }
}

// A2A-PLATFORM KEEPALIVE-IMPL / LOCAL-GATEWAY
// 插件注册点 —— 全 App 唯一的桥控制器，也是**唯一**的 rootViewController
// （`KeepAliveSceneDelegate` 只装这一个；不派生第二个桥控制器）。
//
// 为什么要有这个子类：Capacitor 8.5.3 里自定义插件唯一的注册入口是
// `CAPBridgeViewController.capacitorDidLoad()`（CAPBridgeViewController.swift:164 是 open func，
// 在 :53 的 loadView 里被调用，早于 viewDidLoad → loadWebView）。注册动作最终落到
// `JSExport.exportJS` → `WKUserContentController.addUserScript`（JSExport.swift:108），
// 也就是必须在 WebView 开始导航之前完成，否则本次页面拿不到插件表，
// JS 侧 `Capacitor.isPluginAvailable(...)` 恒为 false。
//
// 仓库里该 override 写在 ImageSaverPlugin.swift:80-85 的 AppBridgeViewController 上，
// 那个文件不在本次允许改动范围，所以这里用子类补一次注册：super 保留 ImageSaver /
// ExternalUrl 原注册，再追加 KeepAlive 与 LocalGateway。
//
// 为什么两个插件都挂在这一个控制器上：桥控制器有且只有一个能成为根视图，
// 多派生一层（曾经的 `LocalGatewayBridgeViewController`）就等于把注册动作放进
// 一个永远不会被实例化的类里 —— 插件恒为未注册，与静态库链没链上无关。
// 所以注册动作全部收在这一处，`LocalGatewayPlugin.swift` 不再另给桥控制器。
//
// A2A-PLATFORM IOS-WEBVIEW-RESILIENCE
// 低内存时 WebContent 进程被杀 → 页面白屏，而 AVAudioSession 还在播、watchdog 心跳照打，
// 保活链看起来完全正常，用户只能杀进程重开。本类现在补两条系统回调：
//   · `webViewWebContentProcessDidTerminate(_:)` → 记一次「webcontent 重启」并重载页面；
//   · `didReceiveMemoryWarning()` → 记一次「内存警告」再交给 super。
// 两条都写进 `KeepAliveState.summary`（经 `KeepAliveWatchdog`），与用户主动下拉刷新区分开。
//
// 协议归属先确认再写，别猜：
//   `webViewWebContentProcessDidTerminate:` 声明在 **WKNavigationDelegate**
//   （WebKit `Source/WebKit/UIProcess/API/Cocoa/WKNavigationDelegate.h:167`，iOS 9.0+），
//   不在 WKUIDelegate（那边只有 alert/confirm/prompt、createWebViewWith、media capture 那族）。
//   所以它既不是 UIViewController 的生命周期方法，也不是 CAPBridgeViewController 的成员 ——
//   在这里「override」只能落成「实现 WKNavigationDelegate 的协议方法」。
//   `didReceiveMemoryWarning()` 才是 UIViewController 的方法，可以正常 override。
//
// 为什么必须同时换 navigationDelegate：Capacitor 8.5.3 在
// `CAPBridgeViewController.prepareWebView`（CAPBridgeViewController.swift:292-323）里把
// `aWebView.navigationDelegate` 指到它自己 new 出来的 `WebViewDelegationHandler`（:321），
// 不是桥控制器。只在控制器上实现协议方法、不动这个指针，等于写了一段永不触发的死代码。
// 也不能整个换掉 Capacitor 的 handler：它同时是 uiDelegate 与 scrollView.delegate，并持有
// `contentController`（插件表就注入在这里，见 JSExport.swift:108）。
// 所以：保留 handler 并当作转发目标，只把 navigationDelegate 换成这个控制器，
// 除「进程终止」外的每个导航回调原样转给 Capacitor —— 行为不变，多出来的只有记账。
class KeepAliveBridgeViewController: AppBridgeViewController, WKNavigationDelegate {

    /// Capacitor 的导航代理：转发目标。弱引用即可 —— `CapacitorBridge` 强持有它，
    /// 桥又由本控制器强持有；这里再强一次只是与桥互相拽住。
    private weak var capacitorNavigationDelegate: WebViewDelegationHandler?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KeepAlivePlugin())
        // A2A-PLATFORM LOCAL-GATEWAY
        // 本机网关插件。不注册的后果不是「功能降级」，而是首屏「用本机网关」
        // 永远不可用：JS 侧 `Capacitor.isPluginAvailable('LocalGateway')` 恒为 false。
        bridge?.registerPluginInstance(LocalGatewayPlugin())
        installWebViewResilience()
    }

    /// 把 navigationDelegate 换成自己，并把 Capacitor 的 handler 存成转发目标。
    ///
    /// 调用点必须在 `loadWebView()` 之前：`capacitorDidLoad()` 由 `loadView()` 调用
    /// （CAPBridgeViewController.swift:53），早于 `viewDidLoad` → `loadWebView`（:60-63），
    /// 因此首屏导航就已经走这条代理，不用等第二次加载才生效。
    private func installWebViewResilience() {
        guard let webView = webView else {
            CAPLog.print("⚡️  webView 未就绪，低内存回调未接线")
            return
        }
        guard let capacitorBridge = bridge as? CapacitorBridge else {
            CAPLog.print("⚡️  bridge 不是 CapacitorBridge，低内存回调未接线")
            return
        }
        capacitorNavigationDelegate = capacitorBridge.webViewDelegationHandler
        webView.navigationDelegate = self
    }

    // MARK: - WKNavigationDelegate
    // Capacitor 的 handler 实际实现了下面这几条（WebViewDelegationHandler.swift:45-170），
    // 这里逐条照原签名转发。handler 没实现的协议方法这里也不实现，WebKit 看到的可选方法集合
    // 与改动前一致。media capture / orientation 那两条属于 WKUIDelegate，仍由 handler 承担
    // （uiDelegate 没被换），不在这里重复。

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        capacitorNavigationDelegate?.webView(webView, didStartProvisionalNavigation: navigation)
    }

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let handler = capacitorNavigationDelegate else {
            decisionHandler(.allow)
            return
        }
        handler.webView(webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        capacitorNavigationDelegate?.webView(webView, didFinish: navigation)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        capacitorNavigationDelegate?.webView(webView, didFail: navigation, withError: error)
    }

    func webView(_ webView: WKWebView,
                 didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        capacitorNavigationDelegate?.webView(webView,
                                            didFailProvisionalNavigation: navigation,
                                            withError: error)
    }

    func webView(_ webView: WKWebView,
                 didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let handler = capacitorNavigationDelegate else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        handler.webView(webView, didReceive: challenge, completionHandler: completionHandler)
    }

    /// WebContent 进程被系统回收 —— 低内存下最常见的那条路径。
    ///
    /// 先记账（`KeepAliveState` 里自增计数，`summary` 立刻可见），再交给 Capacitor 的 handler：
    /// 它执行 `bridge?.reset()` + `webView.reload()`，与官方语义一致，不另造一套。
    /// handler 缺失（接线失败）时退化成裸 `reload()`：白屏至少能被一次重载救回来。
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        KeepAliveWatchdog.shared.noteWebContentProcessTerminated()
        if let handler = capacitorNavigationDelegate {
            handler.webViewWebContentProcessDidTerminate(webView)
        } else {
            webView.reload()
        }
    }

    // MARK: - UIViewController

    /// 系统发来的内存警告。只记账，不主动清缓存、不动 WebView：这里没有可靠的释放动作，
    /// 真正的兜底是上面那条「进程终止后重载」，乱释放只会让页面更早白屏。
    override func didReceiveMemoryWarning() {
        KeepAliveWatchdog.shared.noteMemoryWarning()
        super.didReceiveMemoryWarning()
    }
}

// A2A-PLATFORM KEEPALIVE-IMPL
// 用 KeepAliveBridgeViewController 建根视图（原逻辑在 SceneDelegate.scene(_:willConnectTo:options:)，
// 五行动作原样搬过来，只换控制器的类）。openURLContexts / continue userActivity /
// sceneDidEnterBackground / sceneWillEnterForeground 全部继承 SceneDelegate，未复制一份。
final class KeepAliveSceneDelegate: SceneDelegate {
    override func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = KeepAliveBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }
}
