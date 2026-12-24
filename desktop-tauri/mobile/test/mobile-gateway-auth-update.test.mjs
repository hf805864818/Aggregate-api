import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
register('./ts-resolve-hook.mjs', import.meta.url)
const model = await import('../src/core/mobile-login-model.ts')
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')

test('A2A-AUTH-BROWSER-FIX：系统浏览器仅用于普通 https OAuth，不抢内嵌或 Cookie 方式', () => {
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth' }), true)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth', desktopOnly: true }), false)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth', browserMode: 'plugin' }), false)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth', cookieCapture: 'wps' }), false)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth', mobileAuth: { url: 'https://example.test/', capture: { kind: 'cookies' } } }), false)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth', localOnly: true }), false)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'oauth', unavailableReason: 'no' }), false)
  assert.equal(model.canRunLoginInSystemBrowser({ type: 'api' }), false)
})

test('A2A-AUTH-BROWSER-FIX：外部授权保持默认 App 内、前后台恢复轮询、网关切换后冻结任务', () => {
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.match(sheet, /systemBrowserPreference && canRunLoginInSystemBrowser\(currentMethod\)/)
  assert.match(sheet, /mode: mobileWebMode \? 'mobile' : \(inAppMode && !systemBrowser \? 'embedded' : 'external'\)/)
  assert.match(sheet, /document\.addEventListener\('visibilitychange', poll\)/)
  assert.match(sheet, /gatewayBase=\{loginBase\}/)
  const panel = read('../src/views/MobileInteractionPanel.tsx')
  assert.match(panel, /gatewayBase && apiBase\(\) !== gatewayBase/)
  assert.match(panel, /gatewayMismatch \|\| !stateToken/)
})

test('A2A-PANEL-FIX：原生 App 有系统浏览器管理入口，且 HTML 入口不是目录地址', () => {
  const gateway = read('../src/views/GatewaySection.tsx')
  assert.match(gateway, /openExternalUrl\(`\$\{base\}\/`\)/)
  assert.doesNotMatch(gateway, /`\$\{base\}\/m\/`/)
  assert.match(gateway, /打开网页管理面板/)
})

test('A2A-UPDATE-FIX：OEM 更新只读固定仓库、忽略官方版、下载须有摘要', () => {
  const updater = read('../src/core/updater.ts')
  assert.match(updater, /const OEM_REPO_API = 'https:\/\/api\.github\.com\/repos\/hf805864818\/Aggregate-api\/releases'/)
  assert.match(updater, /!item\.draft && !item\.prerelease/)
  assert.match(updater, /compareOemVersions\(tag, appVersion\) > 0/)
  assert.match(updater, /isAllowedOemGithubDownload/)
  assert.doesNotMatch(updater, /getCachedMobileUpdate[\s\S]*?\/api\/update\/status/)
  assert.match(updater, /OEM 安装包缺少可信校验摘要/)
})

test('OEM SemVer：3.7.4-oem.13 大于 3.7.4-oem.12，3.7.4 不会大于 OEM 序号', async () => {
  const u = await import('../src/core/updater.ts')
  assert.ok(u.compareOemVersions('3.7.4-oem.13', '3.7.4-oem.12') > 0)
  assert.ok(u.compareOemVersions('3.7.4-oem.12', '3.7.4-oem.13') < 0)
  assert.ok(u.compareOemVersions('3.7.4', '3.7.4-oem.12') < 0) // raw official tag not releaseVersionTag; never makes OEM update\n  assert.equal(u.normalizeOemRelease({ tag_name: 'v3.7.5', assets: [] }, '3.7.4-oem.12').hasUpdate, null)
  assert.equal(u.compareOemVersions('3.7.5-oem.1', '3.7.4-oem.12'), 1)
})

test('OEM Release：测试 android/ios/web 平台具体资产、digest 与缺摘要拒绝', async () => {
  const u = await import('../src/core/updater.ts')
  const apk = { name: 'Agent2API-3.7.4-oem.13.apk', size: 1024, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'https://github.com/hf805864818/Aggregate-api/releases/download/oem-v3.7.4-oem.13/Agent2API-3.7.4-oem.13.apk' }
  const ipa = { ...apk, name: 'Agent2API-3.7.4-oem.13.ipa', browser_download_url: apk.browser_download_url.replace('.apk', '.ipa') }
  const release = { tag_name: 'oem-v3.7.4-oem.13', draft: false, prerelease: false, body: 'notes', assets: [apk, ipa] }
  const a = u.normalizeOemRelease(release, '3.7.4-oem.12', 'android')
  assert.equal(a.latestVersion, '3.7.4-oem.13'); assert.equal(a.hasUpdate, true); assert.equal(a.digest, 'a'.repeat(64)); assert.equal(a.asset.name, apk.name)
  const io = u.normalizeOemRelease(release, '3.7.4-oem.12', 'ios')
  assert.equal(io.asset.name, ipa.name); assert.equal(io.digest, 'a'.repeat(64))
  assert.equal(u.normalizeOemRelease(release, '3.7.4-oem.12', 'web').asset, null)
  assert.equal(u.normalizeOemRelease({ ...release, assets: [{ ...apk, digest: null }] }, '3.7.4-oem.12', 'android').hasUpdate, null)
  assert.equal(u.normalizeOemRelease({ ...release, assets: [{ ...apk, digest: null }] }, '3.7.4-oem.12', 'android').noAsset, true)
  assert.equal(u.normalizeOemRelease({ ...release, tag_name: 'v3.7.5' }, '3.7.4-oem.12', 'android').hasUpdate, null)
  assert.equal(u.normalizeOemRelease({ ...release, draft: true }, '3.7.4-oem.12', 'android').latestVersion, '3.7.4-oem.13')
})

test('A2A-AUTH-FIX：授权 API 固定原始网关地址，避免跨服务器轮询、回调或取消', () => {
  const api = read('../src/core/api.ts')
  const client = read('../src/core/client.ts')
  assert.match(api, /waitDynamicLogin\(state: string, signal\?: AbortSignal, gatewayBase\?: string\)/)
  assert.match(api, /cancelDynamicLogin\(state: string, gatewayBase\?: string\)/)
  assert.match(api, /gatewayBase \? \{ gatewayBase \} : \{\}/)
  assert.match(client, /init\.gatewayBase/)
  assert.match(client, /if \(!pinned\) requireCurrentServer\(identity\)/)
  assert.match(client, /授权任务只能提交到当前网页所属网关/)
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.doesNotMatch(sheet, /if \(apiBase\(\) !== flowBase\) \{ clearInterval\(timer\); controller\.abort\(\); return \}/)
  assert.match(sheet, /waitDynamicLogin\(oauthFlowToken, controller\.signal, flowBase\)/)
  assert.match(sheet, /cancelDynamicLogin\(token, flowBase\)/)
})

test('A2A-PANEL-FIX：浏览器 Cookie 登录探测由服务端确认，普通浏览器不强制 body 令牌', () => {
  const app = read('../src/App.tsx')
  const client = read('../src/core/client.ts')
  const auth = read('../src/core/auth.ts')
  assert.match(app, /if \(!cookieChecked \|\| cookieSession === 'checking'\) return/)
  assert.match(app, /if \(cookieSession !== 'authenticated'\) return/)
  assert.match(client, /export async function hasCookieSession/)
  assert.match(auth, /const cookieMode = !isPackaged\(\)/)
  assert.match(auth, /if \(cookieMode\)/)
})

test('A2A-UPDATE-FIX：启动读缓存会过期后刷新 OEM，检查有超时且手动失败清红点', () => {
  const updater = read('../src/core/updater.ts')
  const settings = read('../src/views/SettingsView.tsx')
  assert.match(updater, /UPDATE_CACHE_TTL_MS/)
  assert.match(updater, /checkedAt: Date.now\(\)/)
  assert.match(updater, /UPDATE_TIMEOUT_MS/)
  assert.match(updater, /response\.status === 429/)
  assert.match(settings, /setUpdateInfo\(null\)\s+store\.setMobileUpdate\(null\)/)
})


test('A2A-AUTH-FIX：原生页面 origin 与固定网关分离、能力令牌、交互与取消绑定均存在', () => {
  const client = read('../src/core/client.ts')
  const panel = read('../src/views/MobileInteractionPanel.tsx')
  const managed = read('../src/views/MobileManagedLogin.tsx')
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.match(client, /export function buildPinnedHeaders/)
  assert.match(client, /isPackaged\(\) && isLoopbackBase\(targetBase\) && new URL\(targetBase\)\.port === '3065' \? localCapability\(\)/)
  assert.match(client, /if \(!isPackaged\(\)\) \{/) 
  assert.match(client, /if \(!pinned\) await ensureFreshSession\(\)/)
  assert.match(panel, /wb:management-session-changed/)
  assert.match(panel, /submitLoginInteraction\(body, gatewayBase\)/)
  assert.match(managed, /submitLoginInteraction\(\{[\s\S]*?\}, gatewayBase\)/)
  assert.match(sheet, /activeFlowBaseRef/)
})


test('A2A-PANEL-FIX：Cookie 不可用时回退 body 令牌，旧缓存失败被自动清理', () => {
  const auth = read('../src/core/auth.ts')
  const updater = read('../src/core/updater.ts')
  const store = read('../src/core/store.ts')
  assert.match(auth, /if \(data\?\.accessToken && data\?\.refreshToken\)/)
  assert.match(auth, /storeServerAuth\(serverId, data\.accessToken/)
  assert.match(updater, /localStorage\.removeItem\(UPDATE_CACHE_KEY\)/)
  assert.match(store, /patchState\(\{ mobileUpdate: null \}\)/)
})


test('第三轮：Cookie 回退固定同源请求带鉴权，未知网络暂不判登出，登出重探测', () => {
  const client = read('../src/core/client.ts')
  const app = read('../src/App.tsx')
  const auth = read('../src/core/auth.ts')
  const settings = read('../src/views/SettingsView.tsx')
  assert.match(client, /export function buildPinnedHeaders/)
  assert.match(client, /!isPackaged\(\) && typeof location !== 'undefined' && normalizeBase\(gatewayBase\) === normalizeBase\(location\.origin\)/)
  assert.match(client, /return buildHeaders\(extra\)/)
  assert.match(client, /!pinned && noAuthReplay && managementSessionGeneration\(\) !== management/)
  assert.match(client, /new URL\(targetBase\)\.port === '3065' \? localCapability\(\)/)
  assert.match(client, /CookieSessionProbe/)
  assert.match(client, /return 'unavailable'/)
  assert.match(app, /cookieSession === 'unavailable'/)
  assert.match(app, /wb:management-session-changed/)
  assert.match(auth, /return \{ ok: false, error:/)
  assert.match(settings, /if \(!result\.ok && !isPackaged\(\)\)/)
})


test('第三轮补充：固定网关续期只刷新目标服务器，且 Android release 重定向路径收窄', () => {
  const client = read('../src/core/client.ts')
  const java = read('../android/app/src/main/java/com/agent2api/mobile/ApkUpdateConnection.java')
  assert.match(client, /async function tryRefreshPinned\(gatewayBase: string\)/)
  assert.match(client, /const pendingKey = `pinned:\$\{target\.id\}`/)
  assert.match(client, /storeServerAuth\(target\.id, data\.accessToken, data\.refreshToken, data\.expiresIn\)/)
  assert.match(client, /if \(pinned && init\.gatewayBase\) await ensureFreshPinnedSession\(init\.gatewayBase\)/)
  assert.match(client, /readErrorType\(payload\) === 'panel_login_required' && retry/)
  const pinnedStart = client.indexOf('async function tryRefreshPinned')
  const pinnedEnd = client.indexOf('async function ensureFreshPinnedSession', pinnedStart)
  const pinnedBody = client.slice(pinnedStart, pinnedEnd)
  assert.ok(pinnedStart >= 0 && pinnedEnd > pinnedStart)
  assert.match(pinnedBody, /headers\['x-panel-refresh'\] = refreshToken/)
  assert.doesNotMatch(pinnedBody, /storeServerAuth\(serverId/)
  assert.match(pinnedBody, /storeServerAuth\(target\.id/)
  assert.match(java, /release-assets\.githubusercontent\.com[\s\S]*?path\.startsWith\("\/github-production-release-asset-"\)/)
})


test('遗留项修复：OEM APK 下载前交叉验证 SHA256SUMS、Android 签名 CDN 支持 query', () => {
  const updater = read('../src/core/updater.ts')
  const java = read('../android/app/src/main/java/com/agent2api/mobile/ApkUpdateConnection.java')
  assert.match(updater, /async function verifyOemChecksum\(url: string, expectedDigest: string\)/)
  assert.match(updater, /OEM SHA256SUMS 与 GitHub 摘要不一致，已中止下载/)
  assert.match(updater, /await verifyOemChecksum\(url, info\.digest\)/)
  assert.match(java, /boolean signedAssetHost/)
  assert.match(java, /url\.getQuery\(\) != null && !signedAssetHost/)
})


test('更新卡片展示上次检查时间', () => {
  const settings = read('../src/views/SettingsView.tsx')
  assert.match(settings, /最近检查/)
  assert.match(settings, /updateInfo\?\.checkedAt/)
})


test('系统浏览器授权闭环与 iOS 原生下载校验桥接入', () => {
  const model = read('../src/core/mobile-login-model.ts')
  const browser = read('../src/core/mobile-browser-login.ts')
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  const ios = read('../ios/App/App/BrowserLogin/MobileBrowserAuthPlugin.swift')
  const android = read('../android/app/src/main/java/com/agent2api/mobile/MobileBrowserAuthPlugin.java')
  const iosUpdater = read('../ios/App/App/BrowserLogin/IosUpdaterPlugin.swift')
  assert.match(model, /method\.manualCallback\) return false/)
  assert.match(browser, /openSystemBrowserAuth/)
  assert.match(sheet, /submitDynamicCallback\(token, result\.callbackUrl, requestBase\)/)
  assert.match(ios, /ASWebAuthenticationSession/)
  assert.match(read('../src/core/mobile-browser-login.ts'), /consumeSystemBrowserAuth/)
  assert.match(sheet, /saveSystemBrowserAuthPending/)
  assert.match(android, /consume\(PluginCall call\)/)
  assert.match(android, /agent2api-auth/)
  assert.match(iosUpdater, /hasher\.update\(data: data\)/)
  assert.match(iosUpdater, /文件\.|actual == digest|IPA SHA-256/)
})


test('系统认证会话不劫持网关回跳：仅 agent2api-auth 授权地址才走原生系统浏览器桥', async () => {
  const model = await import('../src/core/mobile-login-model.ts')
  assert.equal(model.systemBrowserCallbackScheme('https://oauth.test/auth?mobile_callback_url=agent2api-auth%3A%2F%2Foauth%2Fcallback'), 'agent2api-auth')
  assert.equal(model.systemBrowserCallbackScheme('https://oauth.test/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A3065%2Fcb'), '')
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.match(sheet, /callbackScheme && hasSystemBrowserAuth\(\)/)
  const ios = read('../ios/App/App/BrowserLogin/IosUpdaterPlugin.swift')
  assert.match(ios, /URLSessionDownloadTask|downloadTask\(with:/)
  assert.match(ios, /read\(upToCount: 1024 \* 1024\)/)
})


test('移动系统回调只识别受控 agent2api-auth 回调值', async () => {
  const model = await import('../src/core/mobile-login-model.ts')
  assert.equal(model.systemBrowserCallbackScheme('https://oauth.test/auth?redirect_uri=agent2api-auth%3A%2F%2Foauth%2Fcallback'), 'agent2api-auth')
  assert.equal(model.systemBrowserCallbackScheme('https://oauth.test/auth?mobile_callback_url=agent2api-auth%3A%2F%2Foauth%2Fcallback'), 'agent2api-auth')
  assert.equal(model.systemBrowserCallbackScheme('https://oauth.test/auth?redirect_uri=agent2api-auth%3A%2F%2Fevil'), '')
})


test('移动网页管理入口使用站点根路径并保留 /m 兼容', () => {
  const gateway = read('../src/views/GatewaySection.tsx')
  assert.match(gateway, /openExternalUrl\(`\$\{base\}\/`\)/)
  assert.doesNotMatch(gateway, /openExternalUrl\(`\$\{base\}\/m`\)/)
  assert.match(read('../../src-tauri/server/src/server/http.rs'), /"\/login" \| "\/login\/" \| "\/m" \| "\/m\/"/)
})


test('A2A-SMS-GATEWAY-FIX：短信登录所有步骤绑定发起时网关', () => {
  const sms = read('../src/views/MobileSmsLogin.tsx')
  assert.match(sms, /const requestBase = apiBase\(\)/)
  assert.match(sms, /gatewayBase: requestBase/)
  assert.match(sms, /fetchLoginInteraction\(flow, controller\.signal, flowBaseRef\.current \|\| apiBase\(\)\)/)
  assert.match(sms, /waitDynamicLogin\(flow, controller\.signal, flowBaseRef\.current \|\| apiBase\(\)\)/)
  assert.match(sms, /callbacks\.current\.onFlowChange\(state, requestBase\)/)
})
