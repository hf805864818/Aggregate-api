import { t } from './i18n'
import { LOCAL_GATEWAY_BASE, PROFILE_BOOT_TIMEOUT_MS, ensureLocalGateway } from './local-gateway'
import { connectToGateway, type ConnectOutcome } from './profile-connect'
import { activateProfile, createProfile } from './profiles'
import { store } from './store'

/**
 * 「本机接入」的登录后续跑。
 *
 * ── 为什么要拆成两段 ──────────────────────────────────────────
 * 建档（`POST /api/profiles`）要求管理面板会话：没有会话时网关回 401
 * `panel_login_required`，客户端顺势把人推去登录页。首装的本机流程因此**必须**
 * 先有会话、再建档 —— 反过来的症状是「登录回来向导重挂、形态被重置、档案仍是空的」，
 * 用户得从头再点一遍，而且第二次仍然 401。
 *
 * 所以向导里选「本机」时只做两件事：把本机网关拉起来、把 127.0.0.1 这条地址静默
 * 落库（不触发会话刷新，否则 401 会先一步把登录页变成不可取消的强制拦截），然后
 * 把「还差哪一步」记进 store 并打开登录页。登录成功后由 `AuthGateView` 调这里续跑：
 *
 *     createProfile(kind=local) → activateProfile → connectToGateway
 *
 * 取消登录则走 `store.cancelPendingLocalProfile()`：回滚临时地址、回二选一。
 *
 * ── 为什么 gatewayUrl 写常量而不是空串 ────────────────────────
 * local 档案的地址是固定的 `http://127.0.0.1:3065`（网关只绑回环）。以前落库写空串，
 * 列表里那条档案就没有可展示的地址，`connectToGateway` 还得反过来按 kind 特判补常量；
 * 后端 `profiles::create` 对 local 不校验地址，写常量既合法又让「档案里存的就是连的
 * 那台」成立。
 */

/**
 * 登录成功后把本机接入剩下的步骤跑完。
 *
 * 返回 `null` 表示没有待续跑的任务；抛错表示登录成功但建档 / 激活失败（待续跑状态
 * 已清掉，不会在下次登录时又自动跑一遍）。
 */
export async function resumePendingLocalProfile(): Promise<ConnectOutcome | null> {
  const pending = store.getState().pendingLocalProfile
  if (!pending) return null
  // 先清状态再干活：失败不该留下一颗「下次登录自动重放」的雷。
  store.clearPendingLocalProfile()
  // 网关可能已经被向导拉起来（`ensureLocalGateway` 读到 running 就直接返回），
  // 但登录期间被系统回收过也不能假设，仍然走一次。
  await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
  const created = await createProfile({
    kind: 'local',
    label: pending.label,
    gatewayUrl: LOCAL_GATEWAY_BASE,
    gatewayKey: '',
  })
  const profile = created?.profile
  if (!profile?.id) throw new Error(t('网关没有返回新建的档案'))
  await activateProfile(profile.id)
  // 真正把客户端切到本机网关；打包形态会写入地址表，调用方随即重载页面。
  const outcome = connectToGateway({
    label: profile.label || pending.label || t('本机网关'),
    gatewayUrl: LOCAL_GATEWAY_BASE,
  })
  // 门禁按 `profiles` 判断要不要留在向导：先把新档案读回来，别让界面停在空列表。
  await store.refreshProfiles()
  return outcome
}
