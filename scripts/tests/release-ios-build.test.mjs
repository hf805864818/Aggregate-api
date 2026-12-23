import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, copyFileSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { nextIosBuildNumber, updateIosVersionFiles } from "../lib/release-utils.mjs"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const PLIST = "desktop-tauri/mobile/ios/App/App/Info.plist"
const PBX = "desktop-tauri/mobile/ios/App/App.xcodeproj/project.pbxproj"

test("iOS CFBundleVersion 自动递增规则：版本递增且不倒退，同版本幂等", () => {
  assert.equal(nextIosBuildNumber("3.7.4-oem.10", "3.7.4-oem.11", 10), 11)
  assert.equal(nextIosBuildNumber("3.7.4-oem.9", "3.7.4-oem.10", 1), 10)
  assert.equal(nextIosBuildNumber("3.7.4-oem.10", "3.7.4-oem.11", 20), 21)
  assert.equal(nextIosBuildNumber("3.7.4-oem.10", "3.7.4-oem.10", 10), 10)
  assert.equal(nextIosBuildNumber("3.7.4-oem.10", "3.8.0", 10), 11)
})

test("updateIosVersionFiles 同步 Info.plist 和 project.pbxproj 两处构建设置", () => {
  const dir = mkdtempSync(join(tmpdir(), "a2a-ios-version-"))
  try {
    const plist = join(dir, "Info.plist"); const pbx = join(dir, "project.pbxproj")
    copyFileSync(join(ROOT, PLIST), plist); copyFileSync(join(ROOT, PBX), pbx)
    const oldPlist = readFileSync(plist, "utf8")
    const oldShort = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(oldPlist)?.[1] || "3.7.4-oem.10"
    const oldBuild = Number(/<key>CFBundleVersion<\/key>\s*<string>([0-9]+)<\/string>/.exec(oldPlist)?.[1] || 10)
    const nextVersion = "3.7.4-oem.11"
    const r = updateIosVersionFiles(plist, pbx, nextVersion, oldShort, oldBuild)
    assert.equal(r.buildNumber, nextIosBuildNumber(oldShort, nextVersion, oldBuild))
    const p = readFileSync(plist, "utf8"); const b = readFileSync(pbx, "utf8")
    assert.ok(p.includes(`<string>${nextVersion}</string>`))
    assert.ok(p.includes(`<string>${r.buildNumber}</string>`))
    assert.equal([...b.matchAll(/CURRENT_PROJECT_VERSION = ([0-9]+);/g)].length, 2)
    assert.ok([...b.matchAll(/CURRENT_PROJECT_VERSION = ([0-9]+);/g)].every(m => m[1] === String(r.buildNumber)))
    assert.equal([...b.matchAll(/MARKETING_VERSION = ([^;]+);/g)].length, 2)
    assert.ok([...b.matchAll(/MARKETING_VERSION = ([^;]+);/g)].every(m => m[1] === nextVersion))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
