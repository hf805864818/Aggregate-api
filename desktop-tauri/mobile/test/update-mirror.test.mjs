import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
register('./ts-resolve-hook.mjs', import.meta.url)

const m = await import('../src/core/update-mirror.ts')

const APK = 'https://github.com/hf805864818/Aggregate-api/releases/download/oem-v3.8.0-oem.1/Agent2API-3.8.0-oem.1.apk'
const isAsset = url => url.startsWith('https://github.com/hf805864818/Aggregate-api/releases/download/')

test('A2A-UPDATE-MIRROR-FIX：镜像列表恰为四个给定加速域名', () => {
  assert.deepEqual(
    m.GITHUB_MIRRORS.map(x => new URL(x).host),
    ['ghfast.top', 'gh-proxy.com', 'gh-proxy.org', 'ghproxy.net'],
  )
})

test('A2A-UPDATE-MIRROR-FIX：只有可信 OEM GitHub 地址才允许改写为镜像地址', () => {
  assert.equal(m.mirrorUrl('https://gh-proxy.com/', APK, isAsset), 'https://gh-proxy.com/' + APK)
  assert.equal(m.mirrorUrl('https://evil.example/', APK, isAsset), null)
  assert.equal(m.mirrorUrl('https://gh-proxy.com/', 'https://github.com/other/repo/releases/download/v1/a.apk', isAsset), null)
  assert.equal(m.mirrorUrl('https://gh-proxy.com/', 'https://agent2api.dev/downloads/x', isAsset), null)
})

test('A2A-UPDATE-MIRROR-FIX：isMirrorUrl 只认配置的镜像 https 域名', () => {
  for (const mirror of m.GITHUB_MIRRORS) assert.equal(m.isMirrorUrl(mirror + APK), true)
  assert.equal(m.isMirrorUrl('https://evil.example/' + APK), false)
  assert.equal(m.isMirrorUrl('http://gh-proxy.com/' + APK), false)
  assert.equal(m.isMirrorUrl('https://user@gh-proxy.com/' + APK), false)
  assert.equal(m.isMirrorUrl('not a url'), false)
})

test('A2A-UPDATE-MIRROR-FIX：候选通道 = 四个镜像 + 直连（直连始终参与竞速）', () => {
  const list = m.listCandidates(APK, isAsset)
  assert.equal(list.length, 5)
  assert.deepEqual(list.slice(0, 4).map(x => x.requestUrl), m.GITHUB_MIRRORS.map(x => x + APK))
  assert.deepEqual(list[4], { requestUrl: APK, trustedUrl: APK, mirror: null })
})

test('A2A-UPDATE-MIRROR-FIX：谁先返回 206 就用谁（不按列表顺序）', async () => {
  const winner = await m.pickFastestMirror(APK, isAsset, async (url, signal) => {
    return new Promise((resolve, reject) => {
      if (url.includes('gh-proxy.org')) return setTimeout(() => resolve({ status: 206 }), 10)
      if (url.includes('gh-proxy.com')) return setTimeout(() => resolve({ status: 206 }), 40)
      if (url === APK) return setTimeout(() => resolve({ status: 206 }), 80)
      // 其余镜像：慢、且返回 403 / 500 之类的非 206
      const t = setTimeout(() => resolve({ status: 403 }), 200)
      signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
    })
  })
  assert.ok(winner)
  assert.equal(winner.mirror, 'https://gh-proxy.org/')
  assert.equal(winner.requestUrl, 'https://gh-proxy.org/' + APK)
})

test('A2A-UPDATE-MIRROR-FIX：更快的候选失败（非 206）后继续等下一个成功的', async () => {
  const winner = await m.pickFastestMirror(APK, isAsset, async (url, signal) => {
    return new Promise((resolve, reject) => {
      if (url.includes('ghfast.top')) return setTimeout(() => resolve({ status: 200 }), 5) // 落地页，不是文件
      if (url.includes('ghproxy.net')) return setTimeout(() => resolve({ status: 206 }), 30)
      const t = setTimeout(() => resolve({ status: 500 }), 100)
      signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
    })
  })
  assert.ok(winner)
  assert.equal(winner.mirror, 'https://ghproxy.net/')
})

test('A2A-UPDATE-MIRROR-FIX：镜像全不可用时回退直连', async () => {
  const winner = await m.pickFastestMirror(APK, isAsset, async url => {
    if (url === APK) return { status: 206 }
    return { status: 502 }
  })
  assert.ok(winner)
  assert.equal(winner.mirror, null)
  assert.equal(winner.requestUrl, APK)
})

test('A2A-UPDATE-MIRROR-FIX：全部候选失败/不可达时返回 null（调用方回退原逻辑）', async () => {
  const winner = await m.pickFastestMirror(APK, isAsset, async () => {
    throw new Error('network down')
  })
  assert.equal(winner, null)
})

test('A2A-UPDATE-MIRROR-FIX：非可信地址不发起任何探测', async () => {
  let calls = 0
  const winner = await m.pickFastestMirror('https://evil.example/a.apk', isAsset, async () => {
    calls += 1
    return { status: 206 }
  })
  assert.equal(winner, null)
  assert.equal(calls, 0)
})

test('A2A-UPDATE-MIRROR-FIX：updater 的 SHA256SUMS 校验走镜像测速；原生下载器含镜像测速', async () => {
  const { readFileSync } = await import('node:fs')
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
  const updater = read('../src/core/updater.ts')
  assert.match(updater, /pickFastestMirror\(sumsUrl\.href, isAllowedOemGithubDownload/)
  const java = read('../android/app/src/main/java/com/agent2api/mobile/ApkUpdateConnection.java')
  assert.match(java, /A2A-UPDATE-MIRROR-FIX/)
  assert.match(java, /ghfast\.top/)
  assert.match(java, /pickFastestMirror/)
  assert.match(java, /getResponseCode\(\) == 206/)
  const swift = read('../ios/App/App/BrowserLogin/IosUpdaterPlugin.swift')
  assert.match(swift, /A2A-UPDATE-MIRROR-FIX/)
  assert.match(swift, /ghproxy\.net/)
  assert.match(swift, /statusCode == 206/)
})
