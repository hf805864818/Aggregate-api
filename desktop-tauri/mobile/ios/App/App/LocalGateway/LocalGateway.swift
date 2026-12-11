// SPDX-License-Identifier: AGPL-3.0-only
//
//  LocalGateway.swift — 本机网关的 C ABI 声明 + 起停封装
//  Agent2API · iOS 本机模式（platform/native/ios/README.md）
//
//  这一层只做两件事：
//    1. 把 `libagent2api_server.a` 导出的四个 C 符号绑成 Swift 函数（@_silgen_name）；
//    2. 把返回值翻译成 Swift 的 Result + 可读文案，供 LocalGatewayPlugin 直接落 lastError。
//
//  它**不含**任何业务逻辑，也不管理线程。阻塞语义（start 最长 60 秒、stop 最长 5 秒）
//  由调用方负责派到后台队列 —— LocalGatewayPlugin 已经这么做了；不要在插件之外
//  的调用点直接在主线程调 start/stop，那是 iOS 的 watchdog 杀进程路径（0x8badf00d）。
//
//  ── 与 Android 的对应关系 ─────────────────────────────────────
//  Android：GatewayRuntime.kt（JNI 薄壳，把异常归一成错误码）
//  iOS    ：本文件（C ABI 薄壳，把错误码归一成 Result）
//  两边的错误码表完全相同（0 / -100 / -101 / -102），见 platform/native/ios/src/lib.rs。
//
//  ── 为什么用 @_silgen_name 而不是桥接头 ────────────────────────
//  桥接头（Objective-C header）要多加一个 .h 文件并改 build setting
//  （SWIFT_OBJC_BRIDGING_HEADER）；三个函数只有三种参数类型，@_silgen_name
//  一行一个，逐字对上 Rust 侧的 `#[no_mangle] pub extern "C"`，不需要维护第二份声明。
//  代价：符号名与签名不再由编译器对照头文件校验 —— 所以下面每个声明都必须与
//  platform/native/ios/src/lib.rs 的签名逐字段对齐，改一边就要改另一边。
//

import Foundation
import Darwin

// MARK: - C ABI

// 这四个函数由 platform/native/ios/src/lib.rs 导出（`#[no_mangle] pub extern "C"`）。
//
// 签名逐字对照：
//   int32_t agent2api_start(const char *home, const char *ui, uint16_t port)
//   int32_t agent2api_stop(void)
//   bool    agent2api_is_running(void)
//   int32_t agent2api_capability(char *buffer, size_t length)
//
// 类型映射依据：
//   * Rust `i32`  ↔ Swift `Int32`
//   * Rust `u16`  ↔ Swift `UInt16`
//   * Rust `bool` ↔ Swift `Bool` —— 两者都是 1 字节，C 侧同一个 `_Bool`
//   * Rust `*const c_char`（= `*const i8`）↔ Swift `UnsafePointer<CChar>?`
//     （`CChar` 在 Darwin 上就是 `Int8`，与 Rust 的 `c_char` 对齐）
//   * Rust `*mut c_char` ↔ Swift `UnsafeMutablePointer<CChar>?`
//   * Rust `usize` ↔ Swift `Int`（`size_t`）
//
// `private` 只是不给其它文件用；@_silgen_name 的符号名不受访问级别影响。

@_silgen_name("agent2api_start")
private func a2aGatewayStart(_ home: UnsafePointer<CChar>?, _ ui: UnsafePointer<CChar>?, _ port: UInt16) -> Int32

@_silgen_name("agent2api_stop")
private func a2aGatewayStop() -> Int32

@_silgen_name("agent2api_is_running")
private func a2aGatewayIsRunning() -> Bool

@_silgen_name("agent2api_capability")
private func a2aGatewayCapability(_ buffer: UnsafeMutablePointer<CChar>?, _ length: Int) -> Int32

// MARK: - 可用性探针

/// 占位桩的标记符号名。
///
/// 为什么用 `dlsym` 而不是第四个 `@_silgen_name`：`@_silgen_name` 生成的是
/// **链接期**引用 —— 符号不存在就链接失败。而真库恰恰**不**导出这个标记
/// （见 lib.rs 的导出清单只有三个），所以必须走运行期查表。
private let a2aPlaceholderStubSymbol = "agent2api_is_placeholder_stub"

/// 入口符号名。同样只用 `dlsym` 查，理由同上：这里要的是「查得到吗」，
/// 不是「调得动吗」—— 后者由上面三个 `@_silgen_name` 在链接期保证。
private let a2aEntrySymbol = "agent2api_start"

// MARK: - 失败

/// 本机网关的失败形态。与 `platform/native/ios/src/lib.rs` 的错误码一一对应。
enum LocalGatewayFailure: Error {
    /// 错误码不在已知表里（真库升级后新增，或内存被踩）。保留原始码，别猜。
    case unknown(code: Int32)
    case notInitialized
    case badArguments
    case startFailed

    init(code: Int32) {
        switch code {
        case -100: self = .notInitialized
        case -101: self = .badArguments
        case -102: self = .startFailed
        default: self = .unknown(code: code)
        }
    }

    /// 原始错误码。写进 lastError，方便用户报问题时对上 native 日志
    /// （Xcode 控制台过滤 `A2A/GatewayRuntime`）。
    var code: Int32 {
        switch self {
        case .notInitialized: return -100
        case .badArguments: return -101
        case .startFailed: return -102
        case .unknown(let code): return code
        }
    }

    /// 给用户看的一句话。与 Android 侧 GatewayRuntime 的文案同义（那边是英文常量，
    /// 这里直接给中文：iOS 的 lastError 会原样显示在设置页）。
    var message: String {
        switch self {
        case .notInitialized:
            return "本机网关初始化失败（数据目录、运行时或数据库迁移出错）"
        case .badArguments:
            return "启动参数不合法（数据目录为空或端口越界）"
        case .startFailed:
            return "本机网关启动失败（端口被占用或监听器装不起来）"
        case .unknown(let code):
            return "本机网关返回未知错误码 \(code)"
        }
    }

    /// 落 lastError 的完整文案：一句话 + 原始码。
    var lastErrorText: String {
        "\(message)（code \(code)）"
    }
}

// MARK: - 状态快照

extension LocalGateway {
    /// 一次调用的状态快照。字段与 Android 的 `statusSnapshot()` 完全一致 ——
    /// JS 侧两个平台共用一份类型，不要在这里加字段。
    struct Snapshot {
        /// 真库是否链进来了。false 时 UI 应当隐藏/禁用「本机网关」开关。
        let available: Bool
        /// 调用**瞬间**的 native 状态。网关是异步起来的，要拿最终状态应稍后再调 status()。
        let running: Bool
        /// 上一次失败的文案，空串表示没有失败记录。
        let lastError: String
    }
}

// MARK: - 入口

/// 本机网关的 Swift 门面。三个动作与 Android 的 `GatewayRuntime` 一一对应。
///
/// 线程：`start` / `stop` 会阻塞（最长 60 s / 5 s），**必须**在后台队列上调用；
/// `available` / `isRunning` 是纯读取，任意线程可调。
enum LocalGateway {

    // MARK: 可用性

    /// 链进来的到底是真库还是占位桩。
    ///
    /// ## 三个来源
    /// Xcode 工程里的 `libagent2api_server.a` 按优先级来自（见 README 第 5 节）：
    ///   1. `App/LocalGateway/libagent2api_server.a` —— CI 单独编好后放进来的**真库**；
    ///   2. Run Script 现场 `cargo build` 出来的**真库**（开发机装了 Rust 工具链时）；
    ///   3. **占位桩** —— 两者都没有时，Run Script 现编一个空实现，只为让链接过得去。
    ///
    /// 第 3 种必须能被识别，否则 UI 会显示「本机网关可用」而每次 start 都返回 -100。
    ///
    /// ## 判定方向为什么是「乐观 + 否定证据」
    /// 入口符号是 `@_silgen_name` 的链接期引用：**库没链上就是链接错误**，编译
    /// 不过，根本走不到运行时。所以「能跑到这一行」本身就证明 ABI 已链接 ——
    /// `available` 的默认值因此是 true，只有找到占位桩标记时才翻成 false。
    /// 反过来写（必须先找到入口符号）会在 dlsym 看不到主二进制符号的构建配置下
    /// 误报不可用，把真库也一起否掉 —— 那种假阴性比假阳性更难查。
    ///
    /// 最坏情况（占位桩链上了、但标记被 dead-strip 掉）：`available` 报 true，
    /// 而 `start()` 立刻返回 -100 并被插件写进 lastError —— 失败是可见的，
    /// 不是静默的。占位桩的 `agent2api_is_running` 里引用了这个标记，专门防
    /// 被 `-dead_strip` 摘掉（见工程里 Run Script 的内联 C 源码）。
    /// 主二进制自身的 dlsym 句柄。
    ///
    /// `RTLD_DEFAULT` 在 iOS 的 Darwin 模块里不对外暴露（Xcode 16.4 / 26.6 实测
    /// "cannot find 'RTLD_DEFAULT' in scope"），改用 `dlopen(nil, RTLD_NOW)` 拿
    /// 全局符号空间；返回 nil 时退回 -2（即 RTLD_DEFAULT 的字面值）。
    private static let globalSymbols: UnsafeMutableRawPointer? = {
        dlopen(nil, RTLD_NOW) ?? UnsafeMutableRawPointer(bitPattern: -2)
    }()

    static let available: Bool = {
        if dlsym(globalSymbols, a2aPlaceholderStubSymbol) != nil {
            return false
        }
        // 不走 dlsym 也不影响结论：入口符号在链接期就已确定存在。
        _ = dlsym(globalSymbols, a2aEntrySymbol)
        return true
    }()

    /// 网关此刻是否在跑。取不到结论一律 false（与 native 侧口径一致）。
    static var isRunning: Bool {
        a2aGatewayIsRunning()
    }

    // MARK: 能力令牌

    /// 能力令牌缓冲长度：32 字节 → 64 个十六进制字符 + NUL。
    /// 与 `platform/native/ios/src/lib.rs` 的 `CAPABILITY_BUFFER_LEN` 必须相等。
    private static let capabilityBufferLength = 65

    /// 取本进程的能力令牌（A2A-PLATFORM S-14）；`nil` = 现在还没有。
    ///
    /// ## 为什么需要它
    /// iOS 上的回环不是应用私有的：同设备任何 App 都能连 `127.0.0.1:3065`。
    /// 网关因此在「无 Key + 回环」那一档额外要求请求带 `x-a2a-capability`，
    /// 值就是这枚进程级令牌 —— 只有本 App 拿得到，因为它只在本进程内存里。
    ///
    /// ## 时机
    /// 令牌由网关在 bootstrap 里生成，`agent2api_start` **成功返回后**一定能取到。
    /// 网关没起时返回 `nil`（不是错误）：此时没有网关在监听，也就没有可访问的
    /// 管理面。取到后由 `LocalGatewayPlugin.start` 推给 WebView
    /// （见 `AppDelegate.swift` 的 `LocalGatewayCapability`）。
    ///
    /// ## 不落盘、不进日志
    /// 只在内存里用一次：不写 UserDefaults / localStorage，也不进 `lastError`
    /// （那一项会原样显示在设置页）。进程结束即消失，网关下次启动换新的一枚。
    static func capabilityToken() -> String? {
        guard available else { return nil }
        var buffer = [CChar](repeating: 0, count: capabilityBufferLength)
        let code = buffer.withUnsafeMutableBufferPointer { pointer -> Int32 in
            // buffer 非空（上面刚按固定长度分配），baseAddress 一定可用。
            guard let base = pointer.baseAddress else { return -101 }
            return a2aGatewayCapability(base, pointer.count)
        }
        guard code == 0 else { return nil }
        // native 侧已写 NUL 结尾；这里按字节拼 UTF-8（令牌是 ASCII 十六进制）。
        // 不用 `String(cString:)`：它在 Swift 6 里被标记为待废弃的宽松解码入口。
        let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
        let token = String(decoding: bytes, as: UTF8.self)
        return token.isEmpty ? nil : token
    }

    // MARK: 起停

    /// 起网关。返回 `.success` 表示**已经在监听**（不是「已受理」）。
    ///
    /// - Parameters:
    ///   - home: 数据目录。落进 `AGENT2API_PROXY_HOME`，由 `paths::config_dir()` 读。
    ///           目录不存在会被 native 侧创建。
    ///   - ui: 前端静态资源目录。传 `nil` 或空串 = 只跑 API，不托管前端资源。
    ///   - port: 监听端口。`0` 会被 native 侧判成参数错误。
    ///
    /// 成功时 `Snapshot.running` 一定是 true（native 侧是同步等就绪才返回的），
    /// 仍建议 UI 过一会儿再用 `status()` 复核一次。
    static func start(home: String, ui: String?, port: UInt16) -> Result<Snapshot, LocalGatewayFailure> {
        guard available else {
            // 占位桩/未链接：不要调 C 函数（它只会返回 -100，文案也不准确）。
            return .failure(.notInitialized)
        }
        let trimmedUI = (ui ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        // 两个指针都只在闭包内有效：native 侧 start() 是同步的，返回时已经用完
        // （数据目录与 ui 目录在 set_var / set_ui_dir 那一刻就被复制走了）。
        // 嵌套 withCString 是为了在「不托管前端」时给 ui 传 NULL，而不是空串 ——
        // native 侧两种都当 None，但传 NULL 更贴近 C 的习惯。
        let code: Int32 = home.withCString { homePtr -> Int32 in
            if trimmedUI.isEmpty {
                return a2aGatewayStart(homePtr, nil, port)
            }
            return trimmedUI.withCString { uiPtr -> Int32 in
                a2aGatewayStart(homePtr, uiPtr, port)
            }
        }

        guard code == 0 else {
            return .failure(LocalGatewayFailure(code: code))
        }
        return .success(snapshot())
    }

    /// 停网关并等它真的退出。本来就没跑也算成功（native 侧返回 0）。
    static func stop() -> Result<Snapshot, LocalGatewayFailure> {
        guard available else {
            return .failure(.notInitialized)
        }
        let code = a2aGatewayStop()
        guard code == 0 else {
            return .failure(LocalGatewayFailure(code: code))
        }
        return .success(snapshot())
    }

    /// 只读快照。`lastError` 由插件层填（native 侧不持有错误文案）。
    static func snapshot() -> Snapshot {
        Snapshot(available: available, running: isRunning, lastError: "")
    }
}
