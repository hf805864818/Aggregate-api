import UIKit
import Capacitor

// A2A-PLATFORM IOS-WIRE
// 保活档位：UserDefaults 键 `keepAliveMode`，取值 `off` / `audio`。
// 默认 off —— 用户没在设置里选过「音频常驻」时，App 不申请后台音频会话、不占 UIBackgroundModes: audio。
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

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        // A2A-PLATFORM IOS-WIRE
        // 只有 audio 档才拉起 AudioKeeper。off 档保持完全静默（不 setCategory、不 setActive），
        // 避免"用户没选却后台常驻"。start() 幂等，用户在前台开档后重复调用无副作用。
        // 注意：这里只起音频常驻，不启 watchdog —— 心跳需要 gatewayBase / installId，
        // 两个参数由 JS 侧配置，尚未入库，见回报「做不到的部分」。
        if KeepAliveMode.current == .audio {
            AudioKeeper.shared.start()
        }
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
        config.delegateClass = SceneDelegate.self
        return config
    }
}
