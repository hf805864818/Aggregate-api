// 手机端通用登录模型单测（纯逻辑，不依赖 Capacitor / 原生工程）。
// 跑法：npm --prefix desktop-tauri/mobile run test:unit（node --test）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  buildCookieHeader,
  canUseInAppLoginMethod,
  cookieCallbackPayload,
  extractCallbackTargets,
  filterCookiesForHosts,
  flowAuthUrl,
  isCallbackUrl,
  isCookieCaptureFlow,
  loginMethodChannel,
  fallbackLoginMethodIndex,
  isManualCallbackMethod,
  isLocalClientOnlyMethod,
  isPluginSideLauncher,
  pickMobileLoginMethodIndex,
} = await import('../src/core/mobile-login-model.ts')

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('登录方式分类：插件自启浏览器 vs 内嵌窗口 OAuth vs 本机客户端', () => {
  assert.equal(isPluginSideLauncher({ type: 'oauth', browserMode: 'plugin' }), true)
  assert.equal(isPluginSideLauncher({ type: 'oauth', browserMode: 'plugin', desktopOnly: true }), false)
  assert.equal(isPluginSideLauncher({ type: 'oauth', browserMode: 'plugin', embeddedOnly: true }), false)
  assert.equal(isPluginSideLauncher({ type: 'oauth', browserMode: 'choice', desktopOnly: true }), false)

  assert.equal(isLocalClientOnlyMethod({ type: 'desktop' }), true)
  assert.equal(isLocalClientOnlyMethod({ type: 'oauth', localOnly: true, desktopOnly: true }), true)
  assert.equal(isLocalClientOnlyMethod({ type: 'oauth', desktopOnly: true }), false)

  assert.equal(canUseInAppLoginMethod({ type: 'oauth', browserMode: 'plugin', desktopOnly: true, embeddedOnly: true }, true), true)
  assert.equal(canUseInAppLoginMethod({ type: 'oauth', browserMode: 'plugin', desktopOnly: true, embeddedOnly: true }, false), false)
  assert.equal(canUseInAppLoginMethod({ type: 'oauth', browserMode: 'plugin' }, true), false)
  assert.equal(canUseInAppLoginMethod({ type: 'oauth', localOnly: true, desktopOnly: true, embeddedOnly: true }, true), false)
  assert.equal(canUseInAppLoginMethod({ type: 'api', browserMode: 'none' }, true), false)
})

test('手机端默认方式：优先 App 内 OAuth，否则粘贴凭据，跳过自启浏览器与本机客户端', () => {
  const antmaas = [
    { type: 'oauth', browserMode: 'plugin', prompts: [] },
    { type: 'oauth', browserMode: 'none', prompts: [{ key: 'cookie' }] },
    { type: 'oauth', browserMode: 'none', prompts: [{ key: 'key' }] },
  ]
  assert.equal(pickMobileLoginMethodIndex(antmaas, true), 1)

  const kuku = [
    { type: 'oauth', browserMode: 'plugin', desktopOnly: true, embeddedOnly: true, prompts: [] },
    { type: 'api', browserMode: 'none', prompts: [{ key: 'cookie' }] },
    { type: 'api', browserMode: 'none', prompts: [{ key: 'credentialJson' }] },
    { type: 'desktop', browserMode: 'none', prompts: [] },
  ]
  assert.equal(pickMobileLoginMethodIndex(kuku, true), 0)
  assert.equal(pickMobileLoginMethodIndex(kuku, false), 1)

  const external = [
    { type: 'oauth', browserMode: 'external', prompts: [] },
    { type: 'api', browserMode: 'none', prompts: [{ key: 'key' }] },
  ]
  assert.equal(pickMobileLoginMethodIndex(external, true), 0)
  assert.equal(pickMobileLoginMethodIndex(external, false), 1)

  // 全部被过滤时退回 0，不崩溃
  assert.equal(pickMobileLoginMethodIndex([{ type: 'oauth', browserMode: 'plugin' }], true), 0)
  assert.equal(pickMobileLoginMethodIndex([], true), 0)
})

test('回调目标提取：loopbackTargets + authUrl 查询串/hash 路由里的 redirect_uri', () => {
  const targets = extractCallbackTargets(
    'https://auth.example.com/start?client_id=1&redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Fcallback%3Fa%3D1',
    ['http://127.0.0.1:53682/callback'],
  )
  assert.deepEqual(targets, ['http://127.0.0.1:53682/callback'])

  const hashTargets = extractCallbackTargets(
    'https://auth.example.com/#/authorize?return_url=https%3A%2F%2Fexample.com%2Fcb',
    ['http://localhost:1455/auth/callback'],
  )
  assert.deepEqual(hashTargets, ['http://localhost:1455/auth/callback', 'https://example.com/cb'])

  // 非 http(s) 或带凭据的 redirect_uri 不进入目标
  assert.deepEqual(extractCallbackTargets('https://a.test/?redirect=javascript:alert(1)', []), [])
})

test('回调判定：loopback 端口匹配、回环兜底、自定义协议、普通页面不误判', () => {
  const targets = ['http://127.0.0.1:53682/callback']
  assert.equal(isCallbackUrl('http://127.0.0.1:53682/callback?code=abc&state=s', targets), true)
  assert.equal(isCallbackUrl('http://localhost:53682/callback?code=abc', targets), true)
  assert.equal(isCallbackUrl('http://127.0.0.1:53682/callback', targets), true)
  assert.equal(isCallbackUrl('http://127.0.0.1:53683/callback?code=abc', targets), false)
  assert.equal(isCallbackUrl('https://auth.example.com/login?next=%2F', targets), false)
  assert.equal(isCallbackUrl('office-raccoon://auth/callback?code=x', targets), true)
  assert.equal(isCallbackUrl('about:blank', targets), false)
  // 未登记端口时靠回环 OAuth 查询串兜底
  assert.equal(isCallbackUrl('http://127.0.0.1:9999/oauth/callback?authorization_code=xyz', []), true)
  // 通配路径：目标为根路径时任意路径都算
  assert.equal(isCallbackUrl('http://127.0.0.1:1455/auth/callback?code=1', ['http://127.0.0.1:1455/']), true)
})

test('Cookie 型流程识别：kuku/dumate/doubaowork/wps 命中，普通 OAuth 不命中', () => {
  assert.equal(
    isCookieCaptureFlow(
      { browserMode: 'plugin', captureCallback: false, manualCallback: false },
      { type: 'oauth', browserMode: 'plugin', desktopOnly: true },
    ),
    true,
  )
  assert.equal(isCookieCaptureFlow({ cookieCapture: 'wps-lingxi' }, { type: 'oauth', browserMode: 'choice', desktopOnly: true }), true)
  // doubaowork 的 login.start 没有 login_ui 装饰，回退看方法声明的内嵌窗口
  assert.equal(
    isCookieCaptureFlow(
      { browserMode: undefined, captureCallback: undefined, manualCallback: undefined },
      { type: 'oauth', browserMode: 'plugin', embeddedOnly: true },
    ),
    true,
  )
  assert.equal(
    isCookieCaptureFlow(
      { browserMode: 'choice', captureCallback: false, manualCallback: true },
      { type: 'oauth', browserMode: 'choice' },
    ),
    false,
  )
  assert.equal(
    isCookieCaptureFlow(
      { browserMode: 'plugin', captureCallback: true, manualCallback: false },
      { type: 'oauth', browserMode: 'plugin', desktopOnly: true },
    ),
    false,
  )
  assert.equal(isCookieCaptureFlow({ browserMode: 'external' }, { type: 'oauth', browserMode: 'external' }), false)
})

test('Cookie 回传只限 allowedHosts，并按域名具体程度去重', () => {
  const cookies = [
    { name: 'authorization', value: 'hmac-1', domain: 'maas.antdigital.com' },
    { name: 'authorization', value: 'parent', domain: '.antdigital.com' },
    { name: 'ALIPAYJSESSIONID', value: 'sso', domain: '.alipay.com' },
    { name: 'unrelated', value: 'x', domain: 'example.com' },
    { name: 'expired', value: 'old', domain: 'maas.antdigital.com', expiresAt: 1 },
  ]
  const allowed = ['maas.antdigital.com', '.antdigital.com']
  const filtered = filterCookiesForHosts(cookies, allowed)
  assert.deepEqual(filtered.map(item => item.name), ['authorization', 'authorization'])
  assert.equal(buildCookieHeader(cookies, allowed), 'authorization=hmac-1')
  assert.equal(buildCookieHeader(cookies, []), '')
  assert.equal(cookieCallbackPayload('kuku', cookies, allowed), 'authorization=hmac-1')

  const kuku = [
    { name: 'BDUSS', value: 'bduss-value', domain: 'baidu.com' },
    { name: 'BDUSS', value: 'sub-value', domain: 'kuku.baidu.com' },
    { name: 'STOKEN', value: 's', domain: 'passport.baidu.com' },
    { name: 'evil', value: 'x', domain: 'evilbaidu.com' },
  ]
  const kukuHeader = buildCookieHeader(kuku, ['baidu.com', 'kuku.baidu.com', 'passport.baidu.com'])
  assert.match(kukuHeader, /BDUSS=sub-value/)
  assert.match(kukuHeader, /STOKEN=s/)
  assert.doesNotMatch(kukuHeader, /evil/)
})

test('flowAuthUrl 兼容 authUrl/url；原生容器接口与视图调用已接通', () => {
  assert.equal(flowAuthUrl({ authUrl: 'https://a.test/', url: 'https://b.test/' }), 'https://a.test/')
  assert.equal(flowAuthUrl({ url: 'https://b.test/' }), 'https://b.test/')
  assert.equal(flowAuthUrl({}), '')

  const java = read('../android/app/src/main/java/com/agent2api/mobile/MobileBrowserLoginPlugin.java')
  const swift = read('../ios/App/App/BrowserLogin/MobileBrowserLoginPlugin.swift')
  for (const text of [java, swift]) {
    assert.match(text, /openAuth/)
    assert.match(text, /allowedHosts/)
    assert.match(text, /callbackTargets/)
    assert.match(text, /captureCookies/)
    assert.match(text, /captureCallback/)
    assert.match(text, /"kind": "callback"|\"kind\", \"callback\"/)
    assert.match(text, /"kind": "cookie"|\"kind\", \"cookie\"/)
  }
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.match(sheet, /mode: mobileWebMode \? 'mobile' : \(inAppMode && !systemBrowser \? 'embedded' : 'external'\)/)
  assert.match(sheet, /isPluginSideLauncher\(currentMethod\)/)
  const panel = read('../src/views/MobileInteractionPanel.tsx')
  assert.match(panel, /openInAppAuth\(/)
  assert.match(panel, /submitDynamicCallback\(stateToken, callbackPayload, gatewayBase\)/)
})

test('callback: only persisted terminal results close', async () => {
  const { callbackSaved } = await import('../src/core/mobile-login-model.ts')
  assert.equal(callbackSaved({ accountId: 'saved' }), true)
  for (const value of [{accepted:true}, {accountId:' '}, ...[{retryable:true},{nextUrl:'https://example.org'},{continue:true},{accepted:false}].map(v => ({accountId:'id', ...v}))]) assert.equal(callbackSaved(value), false)
})
test('legacy choice launcher and QQ callback alternative', () => {
  const oauth = { type:'oauth', browserMode:'choice' }
  assert.equal(isPluginSideLauncher({...oauth,label:'独立浏览器登录豆包工作'}),true)
  assert.equal(pickMobileLoginMethodIndex([{...oauth,label:'QQ 登录'}, {...oauth,localOnly:true}, {...oauth,label:'QQ 登录（粘贴回调地址）'}],true),2)
  assert.equal(isPluginSideLauncher({...oauth,label:'独立浏览器登录',embeddedOnly:true}),false)
})

test('channel routing: same-channel callback in either order, manual choice preserved', () => {
  const base = { type:'oauth', browserMode:'choice' }
  const qq = { ...base, label:'QQ 登录' }
  const wechat = { ...base, label:'微信登录' }
  const qqCb = { ...base, label:'QQ 登录（粘贴回调地址）', manualCallback:true }
  const wxCb = { ...base, label:'微信登录（粘贴回调地址）', manualCallback:true }
  for (const methods of [[qq,wechat,qqCb,wxCb],[qq,wxCb,wechat,qqCb]].map((m,i)=>i===0?m:[m[0],m[1],m[2],m[3]])) {
    assert.equal(pickMobileLoginMethodIndex(methods,true),methods.indexOf(qqCb))
  }
  // 两个渠道的普通 OAuth 不因回调数组顺序而串线。
  assert.equal(pickMobileLoginMethodIndex([qq,wechat,wxCb],true),0)
  assert.equal(pickMobileLoginMethodIndex([wechat,qq,wxCb],true),2)
  assert.equal(fallbackLoginMethodIndex([qq,wechat,wxCb],0,true),-1)
  // 成功失败后的回退只找同渠道回调；不能拿微信回调给 QQ 失败。
  assert.equal(fallbackLoginMethodIndex([qq,wechat,qqCb,wxCb],0,true),2)
  assert.equal(fallbackLoginMethodIndex([qq,wechat,qqCb],1,true),-1)
  assert.equal(loginMethodChannel(qq),'qq')
  assert.equal(loginMethodChannel(wechat),'微信')
  assert.equal(loginMethodChannel({...base,label:'独立浏览器登录'}),'')
  assert.equal(loginMethodChannel({...base,label:'登录',channel:'QQ'}),'qq')
  assert.equal(isManualCallbackMethod(qq),false)
  assert.equal(isManualCallbackMethod(qqCb),true)
})
test('login lifecycle: async flow guarded, failure closes waiting panel once', () => {
  const read = p => readFileSync(new URL(p, import.meta.url),'utf8')
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.doesNotMatch(sheet, /^  activeFlowRef\.current = oauthFlowToken \|\| smsFlow$/m)
  assert.match(sheet, /oauthAttemptRef\.current !== request/)
  assert.match(sheet, /const outcome = classifyDynamicLoginWait\(res\)/)
  assert.match(sheet, /setLoginFlow\(null\)\s+setStatusMsg\(isDesktopBrowserLoginError\(outcome\.message\)/)
  assert.match(sheet, /fallbackLoginMethodIndex\(methods, methodIdx, inAppAvailable\)/)
  const panel = read('../src/views/MobileInteractionPanel.tsx')
  assert.match(panel, /const stillCurrent = \(\) => alive\.current && generation\.current === run/)
  assert.match(panel, /callbackSaved\(res\)/)
})


test('A2A-AUTH-FLOW-CANCEL-FIX：发起登录不因 loginBase 变化重跑加载 effect 而自取消', () => {
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.match(sheet, /const flowBase = activeFlowBaseRef\.current \|\| loginBaseRef\.current \|\| apiBase\(\)/)
  assert.doesNotMatch(sheet, /\}, \[loginBase\]\)\n\n  const handleClose/)
  assert.match(sheet, /\}, \[selectedProvider, cancelActiveFlow\]\)/)
  assert.match(sheet, /loginBaseRef\.current = loginBase/)
})
test('A2A-AUTH-INAPP-RESTORE-FIX：原生 App 普通 OAuth 自动打开旧内嵌 WebView 并可重试', () => {
  const panel = read('../src/views/MobileInteractionPanel.tsx')
  assert.match(panel, /autoInAppRef\.current = stateToken/)
  assert.match(panel, /void handleInAppLogin\(authLinkForAuto\)/)
  assert.match(panel, /onClick=\{\(\) => void handleInAppLogin\(authLink\)\}/)
})
