// SPDX-License-Identifier: AGPL-3.0-only
//
//  SilentWav.swift — 运行时生成 16-bit PCM 全零 WAV
//  Agent2API · iOS 后台保活骨架（platform/ios/KeepAlive/README.md）
//
//  为什么不用资源文件：签名安装 / 重签会换 bundle 内容，运行时生成省掉一个二进制资产，
//  也避免「忘带 wav 资源 → 后台音频常驻静默失效」这种只能靠 8 小时探针才发现的故障。
//  纯函数、无副作用，可直接在单元测试里按字节断言（44 字节头 + 全零数据）。
//

import Foundation

enum SilentWav {

    /// 标准 PCM WAV 头长度：RIFF(4) + size(4) + WAVE(4) + fmt(4+4+16) + data(4+4) = 44。
    static let headerBytes = 44

    /// 生成 `seconds` 秒、`sampleRate` Hz、单声道、16-bit PCM 的全零 WAV。
    ///
    /// - Parameters:
    ///   - seconds: 时长，钳制到 0...3600；<= 0 时返回只有 44 字节头的空 WAV（结构合法，但没有可播帧）。
    ///   - sampleRate: 采样率，钳制到 1...192000；常规用 8000。
    /// - Returns: 完整 WAV 字节。1 秒 @ 8kHz = 44 + 16000 字节。
    static func mono(seconds: Double = 1.0, sampleRate: Int = 8000) -> Data {
        let rate = min(max(sampleRate, 1), 192_000)
        let channels = 1
        let bitsPerSample = 16
        let bytesPerSample = bitsPerSample / 8          // 2
        let blockAlign = channels * bytesPerSample      // 单声道 16bit = 2

        let safeSeconds = min(max(seconds, 0.0), 3600.0)
        // 体积上限 64MB：调用方传进离谱参数时也不一次性吃掉大块内存。
        let maxFrames = (64 * 1024 * 1024) / blockAlign
        let rawFrames = safeSeconds * Double(rate)
        let frames = rawFrames <= 0 ? 0 : Int(min(rawFrames, Double(maxFrames)).rounded())
        let dataBytes = frames * blockAlign

        // 36 = 44 - 8；dataBytes 已被 maxFrames 钳住（<= 64MB），不会溢出 UInt32。
        let riffSize = UInt32(36 + dataBytes)

        var bytes: [UInt8] = []
        bytes.reserveCapacity(headerBytes + dataBytes)

        bytes.append(contentsOf: Array("RIFF".utf8))
        bytes.append(contentsOf: le32(riffSize))
        bytes.append(contentsOf: Array("WAVE".utf8))

        bytes.append(contentsOf: Array("fmt ".utf8))
        bytes.append(contentsOf: le32(16))                          // fmt 子块大小
        bytes.append(contentsOf: le16(1))                           // 1 = PCM
        bytes.append(contentsOf: le16(UInt16(channels)))            // 声道数
        bytes.append(contentsOf: le32(UInt32(rate)))                // 采样率
        bytes.append(contentsOf: le32(UInt32(rate * blockAlign)))   // byteRate
        bytes.append(contentsOf: le16(UInt16(blockAlign)))          // blockAlign
        bytes.append(contentsOf: le16(UInt16(bitsPerSample)))       // 位深

        bytes.append(contentsOf: Array("data".utf8))
        bytes.append(contentsOf: le32(UInt32(dataBytes)))
        bytes.append(contentsOf: [UInt8](repeating: 0, count: dataBytes))   // 全零 PCM

        return Data(bytes)
    }

    // MARK: - 小端字节序

    private static func le16(_ value: UInt16) -> [UInt8] {
        [UInt8(value & 0xFF), UInt8((value >> 8) & 0xFF)]
    }

    private static func le32(_ value: UInt32) -> [UInt8] {
        [
            UInt8(value & 0xFF),
            UInt8((value >> 8) & 0xFF),
            UInt8((value >> 16) & 0xFF),
            UInt8((value >> 24) & 0xFF)
        ]
    }
}
