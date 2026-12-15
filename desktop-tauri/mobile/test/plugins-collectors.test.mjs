// 用量采集插件（服务器侧 local-collectors）纯逻辑单测。
//
// 被测模块 `src/core/plugins-collectors-model.ts` 零 import。
// 样本形状照 `registry.rs::installed_packs_json` 与 `store_remote.rs::store_snapshot`。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  collectorExistingRootCount,
  collectorSourceBucket,
  collectorSourceLabel,
  collectorStatus,
  collectorSummary,
  collectorUpdateFor,
  normalizeLocalCollectors,
  splitCollectorStore,
} from '../src/core/plugins-collectors-model.ts'

const t = (key, params = {}) => {
  let out = key
  for (const [name, value] of Object.entries(params)) out = out.split(`{${name}}`).join(String(value))
  return out
}

function payload() {
  return {
    enabled: true,
    packs: [
      {
        id: 'codex-usage',
        packId: 'usage-digest',
        name: '用量摘要',
        description: '识别本机目录并统计 Token',
        version: '1.2.0',
        signed: true,
        verified: true,
        source: 'usage-digest',
        sourceInfo: { kind: 'official' },
        homepage: 'https://example.com/usage',
        iconUrl: '/plugins/collector-icons/usage-digest',
        enabled: true,
        detected: true,
        detectedRoots: [
          { path: 'C:/Users/me/.codex', kind: 'codex', kindLabel: 'Codex', custom: false, exists: true },
          { path: 'D:/missing', kind: 'custom', kindLabel: '自定义目录', custom: true, exists: false },
        ],
        requests: 12,
        totalTokens: 34567,
        lastTs: 1797341464438,
        lastError: null,
      },
      {
        id: 'bad-pack',
        packId: 'broken-pack',
        name: '坏采集器',
        version: '0.9.0',
        signed: false,
        verified: false,
        source: 'local-import',
        sourceInfo: { kind: 'local' },
        enabled: false,
        detected: false,
        detectedRoots: [],
        requests: 0,
        totalTokens: 0,
        lastTs: 0,
        lastError: '采集器进程退出',
      },
    ],
    store: [
      {
        id: 'usage-digest',
        name: '用量摘要',
        description: '识别本机目录并统计 Token',
        version: '1.3.0',
        icon: '',
        downloads: 10,
        stars: 2,
        sourceKind: 'official',
        installed: true,
        updatable: true,
        asset: { size: 2048 },
      },
      {
        id: 'claude-usage',
        name: 'Claude 用量',
        description: '',
        version: '0.2.0',
        icon: '',
        downloads: 3,
        stars: 0,
        sourceKind: 'community_wasm',
        sourceName: 'Agent2API 社区',
        installed: false,
        updatable: false,
      },
    ],
    updates: [
      {
        id: 'usage-digest',
        current: '1.2.0',
        latest: '1.3.0',
        notes: '修复目录识别',
        page: 'https://example.com/releases',
        prerelease: false,
        sourceKind: 'official',
      },
    ],
    updatableCount: 1,
  }
}

test('collectors_payload_normalizes_backend_shape', async t2 => {
  await t2.test('完整样本：字段 / 目录 / 来源 / 商店 / 更新', () => {
    const data = normalizeLocalCollectors(payload())
    assert.equal(data.enabled, true)
    assert.equal(data.packs.length, 2)
    const pack = data.packs[0]
    assert.equal(pack.id, 'codex-usage')
    assert.equal(pack.packId, 'usage-digest')
    assert.equal(pack.version, '1.2.0')
    assert.equal(pack.sourceKind, 'official')
    assert.equal(pack.detectedRoots.length, 2)
    assert.equal(pack.detectedRoots[0].kindLabel, 'Codex')
    assert.equal(pack.detectedRoots[1].exists, false)
    assert.equal(pack.totalTokens, 34567)
    assert.equal(pack.lastTs, 1797341464438)
    assert.equal(pack.lastError, '')
    assert.equal(data.packs[1].lastTs, null)
    assert.equal(data.packs[1].lastError, '采集器进程退出')

    assert.equal(data.store.length, 2)
    assert.equal(data.store[0].updatable, true)
    assert.equal(data.store[0].assetSize, 2048)
    assert.equal(data.store[1].assetSize, null)
    assert.equal(data.store[1].sourceName, 'Agent2API 社区')
    assert.equal(data.updates.length, 1)
    assert.equal(data.updates[0].latest, '1.3.0')
    assert.equal(data.updatableCount, 1)
  })

  await t2.test('缺字段 / 非对象 / 脏条目：安全默认，不崩也不补假条目', () => {
    assert.deepEqual(normalizeLocalCollectors(null), {
      enabled: true,
      packs: [],
      store: [],
      updates: [],
      updatableCount: 0,
    })
    const dirty = normalizeLocalCollectors({
      packs: [null, {}, { packId: 'only-pack' }, { id: 'legacy-id', packId: '' }, 'x'],
      store: [{ id: '' }, { id: 's1' }],
      updates: [{ id: '' }],
      enabled: false,
    })
    assert.deepEqual(dirty.packs.map(item => item.packId), ['only-pack', 'legacy-id'])
    assert.equal(dirty.enabled, false)
    assert.equal(dirty.store.length, 1)
    assert.equal(dirty.store[0].installed, false)
    assert.equal(dirty.updates.length, 0)
    assert.equal(dirty.updatableCount, 0)
  })

  await t2.test('updatableCount 缺失时由 updates 长度兜底', () => {
    const data = normalizeLocalCollectors({ updates: [{ id: 'a', latest: '2' }, { id: 'b', latest: '3' }] })
    assert.equal(data.updates.length, 2)
    assert.equal(data.updatableCount, 2)
  })
})

test('collectors_source_status_and_helpers', async t2 => {
  await t2.test('来源标签与分桶', () => {
    assert.equal(collectorSourceLabel('official', '', true, t), '官方')
    assert.equal(collectorSourceLabel('community_wasm', '', false, t), '社区')
    assert.equal(collectorSourceLabel('custom_source', '我的源', false, t), '我的源')
    assert.equal(collectorSourceLabel('custom_source', '', false, t), '自定义源')
    assert.equal(collectorSourceLabel('github_repo', '', false, t), 'GitHub 仓库')
    assert.equal(collectorSourceLabel('local', '', false, t), '本地导入')
    assert.equal(collectorSourceLabel('local', '', true, t), '官方')
    assert.equal(collectorSourceLabel('unknown', '', false, t), '本地导入')

    assert.equal(collectorSourceBucket('official', false), 'official')
    assert.equal(collectorSourceBucket('community_wasm', false), 'community')
    assert.equal(collectorSourceBucket('custom_source', false), 'custom')
    assert.equal(collectorSourceBucket('github_repo', false), 'custom')
    assert.equal(collectorSourceBucket('local', false), 'local')
    assert.equal(collectorSourceBucket('local', true), 'official')
  })

  await t2.test('更新查找 / 状态 / 目录计数 / 摘要 / 商店分桶', () => {
    const data = normalizeLocalCollectors(payload())
    assert.equal(collectorUpdateFor(data, 'usage-digest').latest, '1.3.0')
    assert.equal(collectorUpdateFor(data, 'missing'), null)
    assert.equal(collectorUpdateFor(null, 'usage-digest'), null)

    assert.equal(collectorStatus({ enabled: false, lastError: '' }), 'disabled')
    assert.equal(collectorStatus({ enabled: true, lastError: 'boom' }), 'error')
    assert.equal(collectorStatus({ enabled: true, lastError: '' }), 'running')

    assert.equal(collectorExistingRootCount(data.packs[0]), 1)
    assert.equal(collectorExistingRootCount(data.packs[1]), 0)
    assert.equal(collectorSummary(data, t), '已装 2 · 可更新 1')
    assert.equal(collectorSummary(null, t), '—')

    const split = splitCollectorStore(data)
    assert.deepEqual(split.installedStore.map(item => item.id), ['usage-digest'])
    assert.deepEqual(split.availableStore.map(item => item.id), ['claude-usage'])
    assert.deepEqual(splitCollectorStore(null), { installedStore: [], availableStore: [] })
  })
})
