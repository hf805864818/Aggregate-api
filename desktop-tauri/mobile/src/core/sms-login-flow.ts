// SPDX-License-Identifier: AGPL-3.0-only
/**
 * 手机端「手机号 + 验证码」登录的纯判据（可单测，不依赖 React）。
 *
 * 背景（用户反馈，3.6.11-oem.1 真机）：填完验证码、账号其实已经添加成功，
 * 但页面既没有 toast 也没有自动关闭。根因是 `MobileSmsLogin` 只在
 * 「interaction === null 且 wait.saved」时调用 onSuccess；有些提供商在验证通过
 * 后仍把 interaction 留在当前步骤（或首次刷新还没返回 null），成功事件就永远
 * 等不到。这里把「什么算成功」「什么算失败」「验证码按钮何时可重发」收成纯函数，
 * 组件与单测共用同一份判据。
 *
 * 字段形状对齐 `core/api.ts` 的 `DynamicLoginWait` / `LoginInteractionStep`，
 * 用最小结构类型，不反向依赖 api.ts（便于 node --test 直接跑）。
 */

/** 一条登录交互步骤（只取判据要用的字段）。 */
export type SmsStepLike = {
  id?: string
  type?: string
}

/** 提交验证码后，服务端的一次回执。 */
export type SmsSubmitAck = {
  accepted?: boolean
  accountId?: string
}

/** 一次成功/失败判定输入。 */
export type SmsSuccessInput = {
  /** 验证码提交接口的回执（`submitLoginInteraction`） */
  ack?: SmsSubmitAck | null
  /** 刚收到的一次步骤读取结果：interaction 为 null 表示流程已结束 */
  interaction?: SmsStepLike | null
  /** 交互结束后再读一次登录状态得到的 wait 结果 */
  wait?: { done?: boolean; saved?: boolean | null; error?: string } | null
  /** 是否已经处于「验证码提交后」阶段：未提交过验证码时，interaction === null 不代表成功 */
  submitted: boolean
}

export type SmsSuccessVerdict =
  | { kind: 'success'; reason: 'wait-saved' | 'ack-accepted' }
  | { kind: 'pending' }
  | { kind: 'error'; message: string }

/**
 * 判定「这次验证码提交之后是否已经登录成功」。
 *
 * 规则（按优先级）：
 *   1. `wait.done && wait.saved` → 成功（既有判据，保持兼容）。
 *   2. `wait.error` → error（真实错误透出，不吞；即使提交回执 accepted 也算失败，
 *      因为保存阶段失败时错误才是权威）。
 *   3. 验证码提交已回执 accepted（或带 accountId）→ 成功。
 *      服务端收下验证码并保存了账号，回执就是权威信号；不能再等界面把
 *      interaction 读成 null —— 有些提供商验证通过后 interaction 仍留在
 *      当前步骤，或刷新慢一拍，那会让用户看到「账号已经在列表里，却没有
 *      toast、抽屉也不关」（3.6.11-oem.1 真机反馈）。
 *   4. 其余 → pending（继续轮询）。
 *
 * 注意：`accepted` 只有在「已经提交过验证码」后才认，避免刚发起登录、
 * 还没填验证码就被误判。
 */
export function judgeSmsLogin(input: SmsSuccessInput): SmsSuccessVerdict {
  const { ack, wait, submitted } = input
  if (wait?.done && wait.saved) return { kind: 'success', reason: 'wait-saved' }
  if (wait?.error) return { kind: 'error', message: wait.error }
  const accepted = Boolean(ack?.accepted) || Boolean(ack?.accountId)
  if (submitted && accepted) return { kind: 'success', reason: 'ack-accepted' }
  return { kind: 'pending' }
}

/**
 * 验证码按钮的文案状态：`countdown > 0` 时显示剩余秒数，否则显示「获取验证码」；
 * 发送中显示「发送中…」。纯函数，组件与单测共用。
 */
export function smsSendButtonLabel(input: {
  busy: string
  countdown: number
  t: (key: string, params?: Record<string, string | number>) => string
}): string {
  const { busy, countdown, t } = input
  if (busy === 'send') return t('发送中…')
  if (countdown > 0) return t('{n} 秒后重发', { n: countdown })
  return t('获取验证码')
}

/**
 * 重发倒计时是否已归零（按钮应恢复可点）。`deadline` 为毫秒时间戳，
 * `now` 可注入，便于单测不使用真实时钟。
 */
export function smsCountdownRemaining(deadline: number, now: number = Date.now()): number {
  if (!Number.isFinite(deadline)) return 0
  return Math.max(0, Math.ceil((deadline - now) / 1000))
}

/**
 * 验证码提交成功后，是否应该把 `completed` 守卫复位：
 * 抽屉关闭后再次打开（同一个 provider:methodIndex 重新挂载）时组件是新的实例，
 * 但如果是同一实例内成功后又换了手机号重来，守卫需要放开，否则 onSuccess 不会
 * 第二次触发。纯判据，供组件在「流程重置」分支调用。
 */
export function shouldResetCompleted(flow: string, done: boolean): boolean {
  return !flow || done
}

/**
 * 短信登录成功后的收尾动作（纯组合，供 AddAccountSheet 与单测共用）：
 *   1. 清掉当前 flow token（先清再关，卸载时的 abort/cancel 不再发请求）；
 *   2. toast「账号添加成功」（成功态）；
 *   3. `refresh(true)` 强制刷新账号列表；
 *   4. 关闭添加抽屉（由调用方传入的 close 执行）。
 *
 * 与桌面端 `add-account-bridge.ts` 的 `afterAdd` 对齐：先 toast + 刷新，再关窗。
 * 返回一个有序动作清单，调用方按序执行（也让单测能断言「先 toast 后关」）。
 */
export type SmsSuccessAction =
  | { type: 'toast'; text: string; tone: 'success' }
  | { type: 'refresh'; force: true }
  | { type: 'close' }

export function smsSuccessActions(t: (key: string) => string): SmsSuccessAction[] {
  return [
    { type: 'toast', text: t('账号添加成功'), tone: 'success' },
    { type: 'refresh', force: true },
    { type: 'close' },
  ]
}

/** 按 `smsSuccessActions` 的顺序执行回调（组件侧薄适配层）。 */
export function runSmsSuccessActions(
  actions: SmsSuccessAction[],
  hooks: {
    toast: (text: string, tone: 'success') => void
    refresh: (force: boolean) => void
    close: () => void
  },
): void {
  for (const action of actions) {
    if (action.type === 'toast') hooks.toast(action.text, action.tone)
    else if (action.type === 'refresh') hooks.refresh(action.force)
    else hooks.close()
  }
}
