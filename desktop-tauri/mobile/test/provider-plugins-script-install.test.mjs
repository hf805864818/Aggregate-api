// 手机端 Magpie 脚本插件（/api/plugins/scripts/*）提交 + 等待后台任务结局的纯逻辑单测。
//
// 回归场景：手机端详情页点「安装」后只发 POST、不等后台任务结局，立刻弹
// 「已在后台安装 …，稍后刷新列表」；任务随后失败（下载 / 校验 / 加载）时错误
// 被吞掉，列表刷新后插件当然没装上。这里钉住：
//   · installScriptPlugin 的请求体形状与桌面一致（source / name / version /
//     trusted / checkinAllowed），并带回响应里的 `operation`；
//   · waitForScriptOperation 只把「任务结束且无 error」当 done，任务失败把服务端
//     原文带回去，超时 / 看不到任务算不确定而不是成功；
//   · 提交那一发同步失败（400 / 403）由 apiCall 抛出，调用方照常看到错误。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

// provider-plugins.ts → client.ts / servers.ts / network.ts 在模块加载期读浏览器
// 全局（localStorage、window、document）。node 下没有，给一份最小桩，只服务于
// 导入期，不参与断言。
const storage = new Map()
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
}
const win = {
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  location: { origin: 'http://127.0.0.1:3065', protocol: 'http:', host: '127.0.0.1:3065' },
}
globalThis.window = win
globalThis.location = win.location
globalThis.document = {
  hidden: false,
  addEventListener() {},
  documentElement: { style: { setProperty() {} }, dataset: {} },
  querySelectorAll: () => [],
  querySelector: () => null,
  body: { appendChild() {} },
}

register('./ts-resolve-hook.mjs', import.meta.url)
const {
  installScriptPlugin,
  waitForScriptOperation,
} = await import('../src/core/provider-plugins.ts')

/** 目录条目（Magpie 官方脚本，豆包工作）：fromScriptRecommendation 的产物形状子集。 */
function scriptItem(overrides = {}) {
  const installSource = 'magpie:@magpie-community/opencode-doubao-work-auth'
  return {
    id: `magpie:${installSource}`,
    name: '豆包工作',
    version: '0.1.27',
    installMode: 'script',
    summary: '',
    source: 'magpie',
    sourceName: '',
    sourceId: '',
    installed: false,
    installedVersion: '',
    enabled: false,
    updateAvailable: false,
    latestVersion: '',
    verified: true,
    icon: '',
    category: 'agent',
    homepage: '',
    repository: '',
    notes: '',
    prerelease: false,
    error: false,
    reason: '',
    providers: [],
    origins: [],
    protocol: 0,
    permissions: [],
    installedAt: 0,
    supportState: '',
    unavailableReason: '',
    publisher: 'official',
    installSource,
    installVersion: 'latest',
    ...overrides,
  }
}

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** 替换 fetch 并记录请求，测试结束恢复。 */
async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

const initialOperation = {
  operationId: 'op-1',
  startedAt: 100,
  active: true,
  action: 'install',
  stage: 'starting',
  error: null,
  target: { id: null, name: null, source: 'magpie:@magpie-community/opencode-doubao-work-auth', version: 'latest' },
}
const doneOperation = {
  ...initialOperation,
  active: false,
  stage: 'done',
  target: { ...initialOperation.target, id: 'script-abc', name: '@magpie-community/opencode-doubao-work-auth', version: '0.1.27' },
}

test('installScriptPlugin_posts_same_shape_as_desktop', async t => {
  await t.test('请求体：source / name = magpie:包名，version = 目录 selector，trusted + checkinAllowed', async () => {
    await withFetch(
      () => jsonResponse(200, { operation: initialOperation }),
      async calls => {
        const operation = await installScriptPlugin(scriptItem())
        assert.equal(calls.length, 1)
        assert.equal(calls[0].url, '/api/plugins/scripts/install')
        assert.equal(calls[0].init.method, 'POST')
        const body = JSON.parse(calls[0].init.body)
        assert.deepEqual(body, {
          name: 'magpie:@magpie-community/opencode-doubao-work-auth',
          source: 'magpie:@magpie-community/opencode-doubao-work-auth',
          version: 'latest',
          trusted: true,
          checkinAllowed: true,
        })
        // 响应里的后台任务被带回给调用方，用于轮询结局
        assert.equal(operation.operationId, 'op-1')
        assert.equal(operation.active, true)
      },
    )
  })

  await t.test('已装脚本重装带 id；未装条目不带（桌面 reinstallRequest 语义）', async () => {
    await withFetch(
      () => jsonResponse(200, { operation: initialOperation }),
      async calls => {
        await installScriptPlugin(scriptItem({ installed: true, id: 'script-abc' }))
        assert.equal(JSON.parse(calls[0].init.body).id, 'script-abc')
      },
    )
    await withFetch(
      () => jsonResponse(200, { operation: initialOperation }),
      async calls => {
        await installScriptPlugin(scriptItem())
        assert.equal('id' in JSON.parse(calls[0].init.body), false)
      },
    )
  })

  await t.test('仓库来源（github:owner/repo）原样提交，不做 magpie: 二次前缀', async () => {
    await withFetch(
      () => jsonResponse(200, { operation: initialOperation }),
      async calls => {
        await installScriptPlugin(
          scriptItem({ installSource: 'github:miaocell/magpie-doubao-work-auth', installVersion: 'main' }),
        )
        const body = JSON.parse(calls[0].init.body)
        assert.equal(body.source, 'github:miaocell/magpie-doubao-work-auth')
        assert.equal(body.version, 'main')
      },
    )
  })

  await t.test('旧网关响应不带 operation 时返回 null（调用方按「不确定」处理，不误报成功）', async () => {
    await withFetch(
      () => jsonResponse(200, {}),
      async () => {
        assert.equal(await installScriptPlugin(scriptItem()), null)
      },
    )
  })

  await t.test('同步校验失败（400）直接抛出，错误不被吞', async () => {
    await withFetch(
      () => jsonResponse(400, { error: { message: 'Magpie 插件包名或版本无效' } }),
      async () => {
        await assert.rejects(() => installScriptPlugin(scriptItem()), /Magpie 插件包名或版本无效/)
      },
    )
  })
})

test('waitForScriptOperation_reports_real_outcome', async t => {
  await t.test('任务结束且无 error → done；轮询的是已装清单里的 scripts.operation', async () => {
    await withFetch(
      () => jsonResponse(200, { scripts: { operation: doneOperation } }),
      async calls => {
        const settled = await waitForScriptOperation(initialOperation)
        assert.equal(settled.state, 'done')
        assert.equal(settled.operation?.operationId, 'op-1')
        assert.ok(calls.length >= 1)
        assert.equal(calls[0].url, '/api/plugins?scope=installed&icons=url')
      },
    )
  })

  await t.test('任务失败 → failed 并带回服务端原文（安装不上时不再弹「已在后台安装」）', async () => {
    const failed = {
      ...initialOperation,
      active: false,
      stage: 'failed',
      error: 'Magpie 社区分发源没有这个插件',
    }
    await withFetch(
      () => jsonResponse(200, { scripts: { operation: failed } }),
      async () => {
        const settled = await waitForScriptOperation(initialOperation)
        assert.equal(settled.state, 'failed')
        assert.equal(settled.operation?.error, 'Magpie 社区分发源没有这个插件')
      },
    )
  })

  await t.test('失败但 error 为空（stage=failed）也算 failed', async () => {
    const failedNoError = { ...initialOperation, active: false, stage: 'failed', error: null }
    await withFetch(
      () => jsonResponse(200, { scripts: { operation: failedNoError } }),
      async () => {
        const settled = await waitForScriptOperation(initialOperation)
        assert.equal(settled.state, 'failed')
      },
    )
  })

  await t.test('进度读不到 / 看不到这条任务 → unknown（不是成功）', async () => {
    await withFetch(
      () => jsonResponse(200, { scripts: { operation: { ...initialOperation, operationId: 'other-op' } } }),
      async () => {
        const settled = await waitForScriptOperation(initialOperation)
        assert.equal(settled.state, 'unknown')
      },
    )
    await withFetch(
      () => jsonResponse(500, { error: { message: 'boom' } }),
      async () => {
        const settled = await waitForScriptOperation(initialOperation)
        assert.equal(settled.state, 'unknown')
      },
    )
  })

  await t.test('一直 active 到超时 → timeout，且不能当成功', async () => {
    const realNow = Date.now
    let clock = 0
    Date.now = () => clock
    // 每个轮询间隔推进超过 OPERATION_TIMEOUT_MS，让第二次循环即超时
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms) => {
      clock += (ms || 0) + 200_000
      return realSetTimeout(fn, 1)
    }
    try {
      await withFetch(
        () => jsonResponse(200, { scripts: { operation: initialOperation } }),
        async () => {
          const settled = await waitForScriptOperation(initialOperation)
          assert.equal(settled.state, 'timeout')
        },
      )
    } finally {
      Date.now = realNow
      globalThis.setTimeout = realSetTimeout
    }
  })
})