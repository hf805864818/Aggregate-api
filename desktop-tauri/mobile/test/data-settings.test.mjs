// 手机端「设置 → 数据」（G-22 / S-12）纯逻辑单测。
//
// 跑法（Node ≥ 22.6 自带 TS 类型擦除）：
//   npm --prefix desktop-tauri/mobile run test:unit
// 或：
//   node --test test/data-settings.test.mjs
//
// 覆盖：数据保留字段范围 / 默认值 / 输入校验 / 缩减确认口径、备份密码与文件名、
// 备份响应头解析、恢复进度 / 结果归一、数据存储 6 项计数与不可用降级、云同步
// 表单 / 载荷 / 间隔校验 / S3 预设识别。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/data-settings.ts')

test('retention_fields_match_server_defaults_and_ranges', async t => {
  await t.test('字段清单与默认值对齐服务端 config/types.rs', () => {
    const keys = logic.RETENTION_FIELDS.map(field => field.key)
    assert.deepEqual(keys, [
      'logRetentionDays',
      'logRetentionCount',
      'requestLogRetentionDays',
      'requestLogRetentionCount',
      'dailyAggregateRetentionDays',
    ])
    assert.deepEqual(logic.RETENTION_DEFAULTS, {
      logRetentionDays: 30,
      logRetentionCount: 10_000,
      requestLogRetentionDays: 99_999,
      requestLogRetentionCount: 1_000_000,
      dailyAggregateRetentionDays: 99_999,
      requestLogEnabled: true,
    })
    assert.equal(logic.DEBUG_RETENTION_DAYS, 3)
  })

  await t.test('天数范围 1–99999，数量范围 1–100000000', () => {
    const byKey = Object.fromEntries(logic.RETENTION_FIELDS.map(field => [field.key, field]))
    for (const key of ['logRetentionDays', 'requestLogRetentionDays', 'dailyAggregateRetentionDays']) {
      assert.equal(byKey[key].kind, 'days')
      assert.equal(byKey[key].min, 1)
      assert.equal(byKey[key].max, 99999)
    }
    for (const key of ['logRetentionCount', 'requestLogRetentionCount']) {
      assert.equal(byKey[key].kind, 'count')
      assert.equal(byKey[key].min, 1)
      assert.equal(byKey[key].max, 100_000_000)
    }
  })
})

test('parse_retention_input_matches_desktop_validation', async t => {
  const days = logic.RETENTION_FIELDS[0]
  const count = logic.RETENTION_FIELDS[1]

  await t.test('接受边界值与带空白的数字串', () => {
    assert.deepEqual(logic.parseRetentionInput(days, '1'), { ok: true, value: 1 })
    assert.deepEqual(logic.parseRetentionInput(days, '99999'), { ok: true, value: 99999 })
    assert.deepEqual(logic.parseRetentionInput(days, '  30  '), { ok: true, value: 30 })
    assert.deepEqual(logic.parseRetentionInput(count, '100000000'), { ok: true, value: 100000000 })
  })

  await t.test('空串 / 非整数 / 科学计数 / 十六进制 / 负数 / 小数一律拒绝', () => {
    for (const raw of ['', '   ', 'abc', '1e2', '0x10', '-1', '1.5', '1 2', '+3']) {
      const result = logic.parseRetentionInput(days, raw)
      assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(raw)}`)
      assert.ok(result.message.length > 0)
    }
  })

  await t.test('越界给出带上下限的提示', () => {
    const low = logic.parseRetentionInput(days, '0')
    assert.equal(low.ok, false)
    assert.ok(low.message.includes('1') && low.message.includes('99999'))
    const high = logic.parseRetentionInput(count, '100000001')
    assert.equal(high.ok, false)
    assert.ok(high.message.includes('100000000'))
  })
})

test('retention_normalize_and_shrink_confirmation', async t => {
  const valid = {
    logRetentionDays: 30,
    logRetentionCount: 10000,
    requestLogRetentionDays: 99999,
    requestLogRetentionCount: 1000000,
    dailyAggregateRetentionDays: 99999,
    requestLogEnabled: true,
  }

  await t.test('完整响应归一成功；缺项 / 越界 / 类型错返回 null', () => {
    assert.deepEqual(logic.normalizeRetention(valid), valid)
    assert.equal(logic.normalizeRetention({ ...valid, logRetentionDays: 0 }), null)
    assert.equal(logic.normalizeRetention({ ...valid, logRetentionCount: 100000001 }), null)
    assert.equal(logic.normalizeRetention({ ...valid, requestLogEnabled: 'yes' }), null)
    const missing = { ...valid }
    delete missing.dailyAggregateRetentionDays
    assert.equal(logic.normalizeRetention(missing), null)
    assert.equal(logic.normalizeRetention(null), null)
  })

  await t.test('改小或读不到旧值时判定为缩减（需二次确认）', () => {
    assert.equal(logic.isRetentionShrink(30, 7), true)
    assert.equal(logic.isRetentionShrink(null, 99999), true)
    assert.equal(logic.isRetentionShrink(30, 30), false)
    assert.equal(logic.isRetentionShrink(30, 60), false)
  })

  await t.test('缩减确认文案区分天数 / 数量与旧值是否已知', () => {
    const days = logic.RETENTION_FIELDS[0]
    const count = logic.RETENTION_FIELDS[1]
    const shrinkDays = logic.retentionShrinkHead(days, 30, 7)
    assert.ok(shrinkDays.includes('30') && shrinkDays.includes('7'))
    const unknownCount = logic.retentionShrinkHead(count, null, 500)
    assert.ok(unknownCount.includes('500') && unknownCount.includes('条'))
    const saved = logic.retentionSavedMessage(days, 7, true)
    assert.ok(saved.includes('7'))
    const savedCount = logic.retentionSavedMessage(count, 500, false)
    assert.ok(savedCount.includes('500'))
  })
})

test('backup_password_rules_match_server', async t => {
  await t.test('导出密码至少 12 个字符', () => {
    assert.equal(logic.validateExportPassword('short'), logic.validateExportPassword('short'))
    assert.ok(logic.validateExportPassword('12345678901').length > 0)
    assert.equal(logic.validateExportPassword('123456789012'), '')
    // 按码点计数：12 个汉字也是 12 位（UTF-8 36 字节 < 1024）
    assert.equal(logic.validateExportPassword('一二三四五六七八九十甲乙'), '')
  })

  await t.test('导出 / 恢复密码 UTF-8 不超过 1024 字节', () => {
    const okAscii = 'a'.repeat(1024)
    assert.equal(logic.validateExportPassword(okAscii), '')
    const tooManyBytes = '密'.repeat(342) // 1026 字节
    assert.ok(logic.validateExportPassword(tooManyBytes).includes('1024'))
    assert.ok(logic.validateRestorePassword(tooManyBytes, 'x.a2ab').includes('1024'))
  })

  await t.test('恢复密码：.a2ab 必填，旧 .sql 可留空', () => {
    assert.ok(logic.validateRestorePassword('', 'backup.a2ab').length > 0)
    assert.equal(logic.validateRestorePassword('any-password', 'backup.a2ab'), '')
    assert.equal(logic.validateRestorePassword('', 'legacy.sql'), '')
    assert.equal(logic.validateRestorePassword('ignored', 'legacy.SQL'), '')
  })

  await t.test('文件类型与大小校验', () => {
    assert.equal(logic.backupFileKind('A.A2AB'), 'a2ab')
    assert.equal(logic.backupFileKind('old.sql'), 'sql')
    assert.equal(logic.backupFileKind('notes.txt'), null)
    assert.equal(logic.backupFileKind('a2ab'), null)
    assert.ok(logic.validateRestoreFile({ name: 'x.txt', size: 10 }).length > 0)
    assert.ok(logic.validateRestoreFile({ name: 'x.a2ab', size: 0 }).length > 0)
    assert.ok(
      logic.validateRestoreFile({ name: 'x.a2ab', size: logic.MAX_BACKUP_BYTES + 1 }).includes('2GB'),
    )
    assert.equal(
      logic.validateRestoreFile({ name: 'x.a2ab', size: logic.MAX_BACKUP_BYTES }),
      '',
    )
  })
})

test('backup_filename_and_headers', async t => {
  await t.test('默认文件名与服务端 file_stamp 同形', () => {
    const stamp = logic.defaultBackupFilename(new Date(2026, 11, 16, 9, 5, 7))
    assert.equal(stamp, 'agent2api-backup-20261216-090507.a2ab')
  })

  await t.test('Content-Disposition 解析与兜底', () => {
    assert.equal(
      logic.fileNameFromDisposition('attachment; filename="agent2api-backup-20261216-010203.a2ab"'),
      'agent2api-backup-20261216-010203.a2ab',
    )
    assert.equal(
      logic.fileNameFromDisposition("attachment; filename*=UTF-8''%E5%A4%87%E4%BB%BD.a2ab"),
      '备份.a2ab',
    )
    const fallback = logic.defaultBackupFilename(new Date(2026, 0, 2, 3, 4, 5))
    assert.equal(logic.backupFilenameFromResponse('', new Date(2026, 0, 2, 3, 4, 5)), fallback)
    assert.equal(
      logic.backupFilenameFromResponse('attachment; filename="../../evil.a2ab"'),
      'evil.a2ab',
    )
    assert.equal(logic.sanitizeBackupFilename('a<b>c?.a2ab'), 'a_b_c_.a2ab')
  })

  await t.test('响应头 x-backup-tables / x-backup-keys 解析与坏 JSON 兜底', () => {
    const tables = logic.parseBackupTablesHeader(
      '[{"table":"kv","rows":3},{"table":"accounts","rows":2},{"bad":1}]',
    )
    assert.deepEqual(tables, [
      { table: 'kv', rows: 3 },
      { table: 'accounts', rows: 2 },
    ])
    assert.deepEqual(logic.parseBackupTablesHeader('not-json'), [])
    assert.deepEqual(logic.parseBackupTablesHeader(null), [])
    assert.deepEqual(logic.parseBackupKeysHeader('["accounts","gatewayKeys",3]'), [
      'accounts',
      'gatewayKeys',
    ])
    assert.deepEqual(logic.parseBackupKeysHeader('{'), [])
  })
})

test('restore_progress_and_result_normalization', async t => {
  await t.test('进度快照归一：active / done / failed / percent 钳制', () => {
    const active = logic.normalizeRestoreProgress({
      active: true,
      phase: '正在把数据写入暂存库…',
      percent: 15,
      startedAt: 1700000000000,
    })
    assert.equal(active.active, true)
    assert.equal(active.done, false)
    assert.equal(active.percent, 15)
    assert.equal(active.phase, '正在把数据写入暂存库…')
    assert.equal(active.startedAt, 1700000000000)

    const idle = logic.normalizeRestoreProgress(null)
    assert.deepEqual(idle, {
      active: false,
      done: false,
      failed: false,
      phase: '',
      percent: 0,
      error: '',
      result: null,
      startedAt: 0,
      finishedAt: 0,
    })
    assert.equal(logic.normalizeRestoreProgress({ percent: 250 }).percent, 100)
    assert.equal(logic.normalizeRestoreProgress({ percent: -5 }).percent, 0)
  })

  await t.test('进度只增不减', () => {
    assert.equal(logic.mergeRestorePercent(15, 8), 15)
    assert.equal(logic.mergeRestorePercent(15, 48), 48)
    assert.equal(logic.mergeRestorePercent(90, 100), 100)
    assert.equal(logic.mergeRestorePercent(Number.NaN, 20), 20)
  })

  await t.test('恢复结果归一（tables / 安全备份 / 密钥警告 / 重加密计数）', () => {
    const result = logic.normalizeRestoreResult({
      tables: [{ table: 'accounts', rows: 3 }, { table: 'kv', rows: 12 }],
      safetyBackup: 'agent2api-pre-restore-1.db',
      restoredKeys: ['accounts', 'cloudSync'],
      reencryptedSecrets: 4,
      localKeysPreserved: true,
      encrypted: true,
      warning: '  密钥指纹不一致  ',
    })
    assert.equal(result.tableCount, 2)
    assert.equal(result.tables[0].table, 'accounts')
    assert.equal(result.safetyBackup, 'agent2api-pre-restore-1.db')
    assert.equal(result.warning, '密钥指纹不一致')
    assert.equal(result.reencryptedSecrets, 4)
    assert.equal(result.localKeysPreserved, true)
    assert.deepEqual(result.restoredKeys, ['accounts', 'cloudSync'])
    assert.equal(result.encrypted, true)

    const empty = logic.normalizeRestoreResult(undefined)
    assert.equal(empty.tableCount, 0)
    assert.equal(empty.safetyBackup, '')
    assert.equal(empty.warning, '')
    assert.equal(empty.localKeysPreserved, false)
  })
})

test('storage_summary_view_gates_counts_on_availability', async t => {
  await t.test('可用时给全 6 项计数与占用', () => {
    const view = logic.storageSummaryView({
      configDir: '/data',
      database: {
        file: '/data/agent2api.db',
        bytes: 2048,
        available: true,
        accounts: 3,
        logs: 120,
        requests: 45,
        dailyDays: 9,
        upstreamRaw: 7,
        downstreamRaw: 11,
        debug: 7,
      },
    })
    assert.equal(view.available, true)
    assert.equal(view.path, '/data/agent2api.db')
    assert.equal(view.bytes, 2048)
    assert.deepEqual(view.counts, {
      accounts: 3,
      logs: 120,
      requests: 45,
      dailyDays: 9,
      upstreamRaw: 7,
      downstreamRaw: 11,
    })
  })

  await t.test('库不可用：计数全为 null，但路径照显（约定路径兜底）', () => {
    const view = logic.storageSummaryView({
      configDir: '/data',
      database: {
        file: '/data/agent2api.db',
        bytes: 0,
        available: false,
        accounts: 0,
        logs: 0,
        requests: 0,
        dailyDays: 0,
        upstreamRaw: 0,
        downstreamRaw: 0,
      },
    })
    assert.equal(view.available, false)
    assert.equal(view.path, '/data/agent2api.db')
    assert.equal(view.bytes, null)
    assert.deepEqual(view.counts, {
      accounts: null,
      logs: null,
      requests: null,
      dailyDays: null,
      upstreamRaw: null,
      downstreamRaw: null,
    })
  })

  await t.test('老服务端只给 debug 时上游调试报文回落 debug；缺项为 null', () => {
    const view = logic.storageSummaryView({
      database: {
        available: true,
        file: '/x.db',
        accounts: 1,
        logs: 2,
        requests: 3,
        dailyDays: 4,
        debug: 5,
      },
    })
    assert.equal(view.counts.upstreamRaw, 5)
    assert.equal(view.counts.downstreamRaw, null)
  })

  await t.test('空响应不抛错', () => {
    const view = logic.storageSummaryView(null)
    assert.equal(view.available, false)
    assert.equal(view.path, '—')
    assert.equal(view.counts.accounts, null)
  })
})

test('cloud_sync_form_payload_and_interval', async t => {
  const view = {
    provider: 's3',
    webdav: { baseUrl: 'https://dav.example/dav/', username: 'u', hasPassword: true, userAgent: 'ua' },
    s3: {
      region: 'auto',
      bucket: 'b',
      accessKeyId: 'id',
      endpoint: 'https://e.r2.cloudflarestorage.com',
      urlStyle: 'path',
      hasSecretKey: true,
      userAgent: '',
    },
    hasSyncPassword: true,
    enabled: true,
    autoSync: true,
    autoSyncIntervalMinutes: 30,
    remoteRoot: 'agent2api-sync',
    profile: 'default',
    status: { lastSyncAt: 1700000000000, lastAction: 'upload' },
    remotePath: 'agent2api-sync/default',
    keyFingerprint: 'abc123',
  }

  await t.test('从视图铺表单：密码字段清空（留空 = 沿用），其余原样', () => {
    const form = logic.cloudSyncFormFromView(view)
    assert.equal(form.provider, 's3')
    assert.equal(form.webdavBaseUrl, 'https://dav.example/dav/')
    assert.equal(form.webdavPassword, '')
    assert.equal(form.s3SecretAccessKey, '')
    assert.equal(form.syncPassword, '')
    assert.equal(form.s3Region, 'auto')
    assert.equal(form.s3UrlStyle, 'path')
    assert.equal(form.enabled, true)
    assert.equal(form.autoSyncIntervalMinutes, 30)
    assert.equal(form.remoteRoot, 'agent2api-sync')
    assert.equal(form.profile, 'default')
  })

  await t.test('载荷键与桌面 payloadOf 一致', () => {
    const form = logic.cloudSyncFormFromView(view)
    const payload = logic.cloudSyncPayload({ ...form, syncPassword: 'new-pass', enabled: false })
    assert.deepEqual(
      Object.keys(payload).sort(),
      [
        'autoSync',
        'autoSyncIntervalMinutes',
        'enabled',
        'profile',
        'provider',
        'remoteRoot',
        's3AccessKeyId',
        's3Bucket',
        's3Endpoint',
        's3Region',
        's3SecretAccessKey',
        's3UrlStyle',
        's3UserAgent',
        'syncPassword',
        'webdavBaseUrl',
        'webdavPassword',
        'webdavUserAgent',
        'webdavUsername',
      ],
    )
    assert.equal(payload.syncPassword, 'new-pass')
    assert.equal(payload.enabled, false)
  })

  await t.test('空视图回落默认值，Provider 归一为 webdav', () => {
    const form = logic.cloudSyncFormFromView(null)
    assert.equal(form.provider, 'webdav')
    assert.equal(form.autoSyncIntervalMinutes, 5)
    assert.equal(form.remoteRoot, 'agent2api-sync')
    assert.equal(form.profile, 'default')
    const odd = logic.cloudSyncFormFromView({ ...view, provider: 'unknown' })
    assert.equal(odd.provider, 'webdav')
  })

  await t.test('自动上传间隔 1–4320 分钟', () => {
    assert.deepEqual(logic.parseCloudSyncInterval('1'), { ok: true, value: 1 })
    assert.deepEqual(logic.parseCloudSyncInterval(4320), { ok: true, value: 4320 })
    assert.equal(logic.parseCloudSyncInterval('0').ok, false)
    assert.equal(logic.parseCloudSyncInterval('4321').ok, false)
    assert.equal(logic.parseCloudSyncInterval('1.5').ok, false)
    assert.equal(logic.parseCloudSyncInterval('').ok, false)
    assert.equal(logic.formatCloudInterval(5), '5 分钟')
    assert.equal(logic.formatCloudInterval(60), '1 小时')
    assert.equal(logic.formatCloudInterval(2880), '2 天')
  })

  await t.test('S3 预设识别', () => {
    assert.equal(logic.detectS3PresetId('https://acc.r2.cloudflarestorage.com', 'auto'), 'r2')
    assert.equal(logic.detectS3PresetId('https://oss-cn-hangzhou.aliyuncs.com', 'cn-hangzhou'), 'oss')
    assert.equal(logic.detectS3PresetId('https://cos.ap-guangzhou.myqcloud.com', 'ap-guangzhou'), 'cos')
    assert.equal(logic.detectS3PresetId('https://obs.cn-north-4.myhuaweicloud.com', 'cn-north-4'), 'obs')
    assert.equal(logic.detectS3PresetId('http://192.168.1.10:9000', 'us-east-1'), 'minio')
    assert.equal(logic.detectS3PresetId('', 'us-east-1'), 'aws')
    assert.equal(logic.detectS3PresetId('https://storage.example.com', 'us-east-1'), 'custom')
  })
})
