// G-24 版本信息页纯逻辑单测（格式化 / 复制文本）。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSystemInfoText,
  channelLabel,
  deploymentLabel,
  formatBytes,
  formatCount,
  formatInfoTime,
  formatOs,
  formatUptime,
  installerLabel,
  onOff,
  textValue,
  updateSupportLabel,
} from '../src/core/system-info.ts'

const t = (key, params = {}) => key.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))

test('system_info_formatters', async t2 => {
  await t2.test('formatBytes 与 formatCount', () => {
    assert.equal(formatBytes(0), '0 B')
    assert.equal(formatBytes(1023), '1023 B')
    assert.equal(formatBytes(1536), '1.5 KB')
    assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
    assert.equal(formatBytes(3 * 1024 ** 3), '3.00 GB')
    assert.equal(formatCount(1234567), '1,234,567')
    assert.equal(formatCount(-1), '—')
    assert.equal(formatCount('bad'), '—')
  })

  await t2.test('time / text / onOff / uptime', () => {
    assert.equal(textValue(null), '—')
    assert.equal(textValue('  x '), 'x')
    assert.equal(textValue('  '), '—')
    assert.equal(onOff(true, t), '开')
    assert.equal(onOff(false, t), '关')
    assert.equal(onOff(null, t), '—')
    const ms = new Date(2026, 0, 2, 3, 4, 5).getTime()
    assert.equal(formatInfoTime(ms), '2026-01-02 03:04:05')
    assert.equal(formatInfoTime(0), '—')
    assert.equal(formatUptime(0, t), '—')
    assert.equal(formatUptime(30, t), '不到 1 分钟')
    assert.equal(formatUptime(120, t), '2 分钟')
    assert.equal(formatUptime(7200, t), '2 小时 0 分钟')
    assert.equal(formatUptime(90000, t), '1 天 1 小时')
  })

  await t2.test('操作系统串避免重复系统名', () => {
    assert.equal(formatOs('windows', 'Windows 11 Pro', t), 'Windows 11 Pro')
    assert.equal(formatOs('linux', 'Ubuntu 24.04', t), 'Linux Ubuntu 24.04')
    assert.equal(formatOs('macos', null, t), 'macOS')
  })

  await t2.test('运行形态 / 安装包 / 通道 / 更新能力标签', () => {
    assert.equal(deploymentLabel('docker', t), 'Docker 容器')
    assert.equal(deploymentLabel('weird', t), 'weird')
    assert.equal(installerLabel('nsis', t), 'Windows 安装包（NSIS）')
    assert.equal(installerLabel('appimage', t), 'AppImage')
    assert.equal(channelLabel('both', t), '正式版与 beta 版')
    assert.equal(channelLabel('beta', t), '仅 beta 版')
    assert.equal(channelLabel('stable', t), '仅正式版')
    assert.equal(updateSupportLabel({ selfUpdate: true }, t), '开')
    assert.equal(updateSupportLabel({ selfUpdate: false }, t), '关')
    assert.equal(updateSupportLabel({ updateCapability: { installSupported: true } }, t), '开')
    assert.equal(updateSupportLabel({ updateCapability: { installSupported: false, reason: 'disabled' } }, t), '关 · 管理员已关闭面板一键更新，请使用手动升级方式。')
    assert.equal(updateSupportLabel({ updateCapability: { installSupported: false, reason: 'readonly' } }, t), '关 · 当前为直接运行的服务端，请停止程序后替换服务端包，再重新启动。')
  })
})

test('system_info_copy_text', async t2 => {
  await t2.test('完整字段进入复制文本且分组齐全', () => {
    const info = {
      app: {
        version: '3.6.10', license: 'AGPL-3.0-only', sourceUrl: 'https://github.com/aimod-cc/Agent2API',
        copyright: 'Copyright (c) 2026 Agent2API', channel: 'stable', schemaVersion: 12, dbSchemaVersion: 12,
      },
      runtime: {
        deployment: 'docker', os: 'linux', osVersion: 'Ubuntu 24.04', arch: 'x86_64', webviewVersion: null,
        pid: 42, startedAt: new Date(2026, 0, 1, 0, 0, 0).getTime(), uptimeSeconds: 3660, debugBuild: false, verbose: true,
      },
      deployment: {
        host: '0.0.0.0', port: 3065, panelPort: 3066, uiHosted: true, configDir: '~/.agent2api',
        dbFile: '~/.agent2api/data.db', dbBytes: 2048, dbAvailable: true, logFile: '~/.agent2api/logs/log.jsonl',
        exePath: '/app/agent2api', installerKind: 'server', selfUpdate: false,
      },
      security: {
        adminRegistered: true, panelAuth: true, apiKeyCount: 3, v1FailClosed: true, panelGate: true,
        allowNoKey: false, updateProxy: true,
      },
      features: {
        debugMode: false, sanitizeFingerprints: true, privacyRedaction: false, cors: true, developerRoleCompat: false,
        thirdPartyReasoningCollapse: true, keepaliveStrip: false, autoContinue: true, autoContinueMaxRounds: 3,
        modelsDev: true, captchaEnabled: false,
      },
      stats: {
        accounts: 10, enabledAccounts: 8, limitedAccounts: 1, models: 25, inFlight: 2,
        requests: 1234, logs: 99, upgradePending: false,
      },
    }
    const text = buildSystemInfoText(info, t)
    for (const group of ['版本', '环境', '位置与端口', '安全', '开关', '计数']) {
      assert.ok(text.includes(`[${group}]`), `missing group ${group}`)
    }
    assert.ok(text.includes('服务端版本: 3.6.10'))
    assert.ok(text.includes('运行形态: Docker 容器'))
    assert.ok(text.includes('操作系统: Linux Ubuntu 24.04'))
    assert.ok(text.includes('监听地址: 0.0.0.0:3065'))
    assert.ok(text.includes('数据库文件: ~/.agent2api/data.db（2.0 KB）'))
    assert.ok(text.includes('网关 Key 数量: 3'))
    assert.ok(text.includes('更新出网线路: 已指定出口'))
    assert.ok(text.includes('自动续写: 开（最多 3 轮）'))
    assert.ok(text.includes('累计请求: 1,234'))
    assert.ok(text.includes('已运行: 1 小时 1 分钟'))
    assert.ok(text.includes('当前界面: 移动端'))
    assert.ok(!text.includes('undefined'))
  })

  await t2.test('空 info 不崩且字段回落占位符', () => {
    const text = buildSystemInfoText({}, t)
    assert.ok(text.includes('服务端版本: —'))
    assert.ok(text.includes('自动续写: 关'))
    assert.ok(text.includes('更新通道: 仅正式版'))
  })
})
