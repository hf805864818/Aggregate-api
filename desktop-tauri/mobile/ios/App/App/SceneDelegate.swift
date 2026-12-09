import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = AppBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    // A2A-PLATFORM IOS-WIRE
    // 进后台：只切常驻状态 + 让 AudioKeeper 重新确认在播。
    //
    // 刻意不做的两件事：
    //  · 不调 KeepAliveWatchdog.shared.shutdown()：它会把 watchdog 计时器与 URLSession 一起
    //    拆掉，回到前台还得重新 start(gatewayBase:installId:)，而这两个参数只有 JS 侧知道；
    //    后台常驻本身也不需要 watchdog 停跑。
    //  · 不调 AudioKeeper.shared.stopForUserOptOut()：那是唯一会 setActive(false) 的入口，
    //    一旦 deactivate，UIBackgroundModes: audio 立刻失效、进程几秒内被挂起，
    //    直接影响保活效果（见 AudioKeeper.swift 文件头「约束 1」）。
    //
    // bringToBackground() 内部做两件事：KeepAliveState.sendToBackground() 把常驻等级从
    // foreground 切到 background（否则 summary 永远显示「前台」），并 audio.rearm(reason:)
    // 让心跳计时清零、后台 5s 内补一次带真实 bg 值的探针。
    func sceneDidEnterBackground(_ scene: UIScene) {
        // A2A-PLATFORM IOS-WIRE
        // 落库侧收尾占位：进入后台前应在此对本地 SQLite 执行
        //   PRAGMA wal_checkpoint(TRUNCATE);  然后关闭数据库句柄，
        // 避免进程被 jetsam 杀掉时留下未 checkpoint 的 WAL。
        // 当前 App 壳没有原生侧 SQLite 句柄（数据在 WKWebView 的 IndexedDB 里），
        // 故此处只留占位，不臆造 Database 类型。
        KeepAliveWatchdog.shared.bringToBackground()
    }

    // A2A-PLATFORM IOS-WIRE
    // 进前台：把常驻等级切回 foreground。不停播、不 deactivate：
    // 停播入口只有 AudioKeeper.stopForUserOptOut()，且只允许用户在前台显式关档时调用。
    func sceneWillEnterForeground(_ scene: UIScene) {
        // A2A-PLATFORM IOS-WIRE
        KeepAliveWatchdog.shared.bringToForeground()
    }
}
