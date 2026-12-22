
import test from "node:test"
import assert from "node:assert/strict"
import { register } from "node:module"
register("./ts-resolve-hook.mjs", import.meta.url)
const { mobileWebAuthOf, isCookieCaptureFlow } = await import("../src/core/mobile-login-model.ts")
test("mobileAuth flow recognized", () => {
  const flow = { mobileAuth: { url: "https://agent.xfyun.cn/studio-credits", allowedHosts: ["agent.xfyun.cn"], capture: { kind: "cookies", required: ["ssoSessionId","account_id"] } } }
  assert.equal(isCookieCaptureFlow(flow), true)
  assert.equal(mobileWebAuthOf(flow)?.capture.kind, "cookies")
})
test("mobileAuth localStorage flow", () => {
  const flow = { mobileAuth: { url: "https://platform.agnes-ai.com/login", allowedHosts: ["platform.agnes-ai.com"], capture: { kind: "localStorage", keys: ["token"] } } }
  assert.equal(isCookieCaptureFlow(flow), false)
  assert.equal(mobileWebAuthOf(flow)?.capture.kind, "localStorage")
})

test("非手机 flow 不会拿 method.mobileAuth 兜底", () => {
  const method = { type: "oauth", browserMode: "plugin", mobileAuth: { url: "https://agent.xfyun.cn/studio-credits", allowedHosts: ["agent.xfyun.cn"], capture: { kind: "cookies" } } }
  assert.equal(mobileWebAuthOf({ browserMode: "plugin", cookieCapture: null }, method), null)
  assert.equal(isCookieCaptureFlow({ browserMode: "plugin", cookieCapture: null }, method), false)
})
