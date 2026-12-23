import { useSyncExternalStore } from 'react'

/**
 * 首装「接入方式二选一」的持久状态（S2 门禁）。
 *
 * ── 要解决的问题 ─────────────────────────────────────────────
 * 打包形态以前只有一条路：没有服务器就直接甩出 `ServerSetupView`（地址 + Key）。
 * 于是「用手机上内嵌的本机网关」这个选项从来没在首装出现过 —— 用户必须先输一个
 * 地址，哪怕他根本不打算连别的电脑。这里把「选哪种」提前到「填什么」之前。
 *
 * ── 三个标记各管一件事 ───────────────────────────────────────
 *   modePicked   用户已经在这个页面做过选择（`agent2api.modePicked = '1'`）。
 *                只要它成立，首装页就不再重复拦人 —— 哪怕他把服务器全删了。
 *   setupPending 选了「用网关服务器」但还没填地址：主界面要让位给服务器表单，
 *                与旧行为逐字一致（这是唯一能配置服务器的入口）。
 *   pickerOpen   设置页「重新选择连接方式」硬打开的首装页。已经配好服务器的
 *                设备也要能回到这一页，所以它不参与 modePicked 的判定。
 *
 * ── 为什么不用 store.ts ─────────────────────────────────────
 * 它只被 App 的门禁、连接横幅和设置页读，生命周期与 store 的服务器状态无关；
 * 放独立模块（同 core/network.ts）可以避免给 AppState 加字段、也不必让
 * store 的重置补丁跟着关心这三个标记。
 */

const MODE_PICKED_KEY = 'agent2api.modePicked'
const SETUP_PENDING_KEY = 'agent2api.setupPending'
const PROFILE_GATE_DONE_KEY = 'agent2api.profileGateCompleted'

export type OnboardingState = {
  /** 在本机 / 网关服务器 / 稍后 之间做过选择 */
  modePicked: boolean
  /** 选了「用网关服务器」，服务器表单还没交出结果 */
  setupPending: boolean
  /** 设置页强制打开的首装页 */
  pickerOpen: boolean
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, '1')
    else localStorage.removeItem(key)
  } catch {
    /* 存储不可用时只影响本次会话的重复拦截，不阻塞界面 */
  }
}

let pickerOpen = false

function buildSnapshot(): OnboardingState {
  return {
    modePicked: readFlag(MODE_PICKED_KEY),
    setupPending: readFlag(SETUP_PENDING_KEY),
    pickerOpen,
  }
}

let snapshot: OnboardingState = buildSnapshot()
const listeners = new Set<() => void>()

function refresh(): void {
  const next = buildSnapshot()
  if (
    next.modePicked === snapshot.modePicked
    && next.setupPending === snapshot.setupPending
    && next.pickerOpen === snapshot.pickerOpen
  ) {
    return
  }
  snapshot = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): OnboardingState {
  return snapshot
}

export function useOnboarding(): OnboardingState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 记下「已经选过」。传 false 等于清掉（设置页的「重新选择连接方式」）。 */
export function markModePicked(on = true): void {
  writeFlag(MODE_PICKED_KEY, on)
  refresh()
}

export function clearModePicked(): void {
  markModePicked(false)
}

/** 选了「用网关服务器」之后置位；「稍后」与「本机网关」都要清掉。 */
export function markSetupPending(on = true): void {
  writeFlag(SETUP_PENDING_KEY, on)
  refresh()
}

/**
 * 当前是不是停在「选了用网关服务器、但地址表单还没交出结果」的中间态。
 *
 * 给 App 的 Android 返回键用：返回键的处理函数只在挂载时创建一次，读不到
 * `useOnboarding()` 的实时快照，所以这里给一个同步取值入口。
 */
export function isSetupPending(): boolean {
  return snapshot.setupPending
}

export function openModePicker(): void {
  if (pickerOpen) return
  pickerOpen = true
  refresh()
}

export function closeModePicker(): void {
  if (!pickerOpen) return
  pickerOpen = false
  refresh()
}

/**
 * 首装门禁：什么时候该先问「用哪台」，而不是直接进服务器表单。
 *
 * `pickerOpen` 优先 —— 那是用户主动要求重选；其余情况只在打包形态、且
 * 一台服务器都没有、且没做过选择时拦。网页形态的「服务器」就是当前 origin，
 * 没有二选一可言。
 */
export function shouldShowModePicker(input: {
  packaged: boolean
  hasServer: boolean
  modePicked: boolean
  pickerOpen: boolean
}): boolean {
  if (input.pickerOpen) return true
  return input.packaged && !input.hasServer && !input.modePicked
}


/**
 * 接入档案首装门禁是否已经完成过。
 *
 * 只在「用户已经成功看到过某个网关的 profiles」或「用户主动切换过服务器」后置位。
 * 这样从已有网关切到本机网关（首次启动、profiles 为空）时，不会把空档案误判成首装。
 * 用户仍可从设置里的「重新选择连接方式 / 新建接入方式」主动打开向导。
 */
export function isProfileGateCompleted(): boolean {
  return readFlag(PROFILE_GATE_DONE_KEY)
}

export function markProfileGateCompleted(on = true): void {
  writeFlag(PROFILE_GATE_DONE_KEY, on)
  refresh()
}
