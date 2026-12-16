import { apiCall } from './client'
import { normalizeLocalCollectors, type LocalCollectorsPayload } from './plugins-collectors-model'

export type {
  CollectorDetectedRoot,
  CollectorStatus,
  CollectorStoreItem,
  CollectorUpdate,
  LocalCollectorPack,
  LocalCollectorsPayload,
} from './plugins-collectors-model'
export {
  collectorExistingRootCount,
  collectorSourceBucket,
  collectorSourceLabel,
  collectorStatus,
  collectorSummary,
  collectorUpdateFor,
  normalizeLocalCollectors,
  splitCollectorStore,
} from './plugins-collectors-model'

/**
 * 服务器侧用量采集插件（local-collectors）接口封装。
 *
 * 服务端契约（`api/local_collectors.rs`）：
 *   GET  /api/local-collectors              → { enabled, packs, store, updates, updatableCount }
 *   POST /api/local-collectors/enable       { id, enabled } → { success, pack }
 *   POST /api/local-collectors/install-store { id }          → { success, pack }（同 id 即更新）
 *   POST /api/local-collectors/uninstall    { id }          → { success, removed }
 *
 * 读路径用 `quiet: true`：`/api/local-collectors` 不在 `USER_READ_PATHS` 里，
 * 只读 Key 拿到 403 时由界面画锁定态（需要管理员会话 / 管理员 Key），不触发
 * 全局登录门禁。写动作保持普通请求：403 `management_access_denied` 会按既有
 * 口径把人送去登录。
 *
 * 当前电脑的 client-collectors（`/api/client-collectors*`）只在桌面端有消费方，
 * 手机端不接这些接口，只在界面上明确标注「桌面专属，不适用」。
 */
export async function fetchLocalCollectors(signal?: AbortSignal): Promise<LocalCollectorsPayload> {
  const raw = await apiCall<unknown>('/api/local-collectors', { signal, quiet: true })
  return normalizeLocalCollectors(raw)
}

export async function setLocalCollectorEnabled(id: string, enabled: boolean, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/local-collectors/enable', {
    method: 'POST',
    body: { id, enabled },
    signal,
  })
}

export async function installStoreCollector(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/local-collectors/install-store', {
    method: 'POST',
    body: { id },
    signal,
  })
}

export async function uninstallLocalCollector(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/local-collectors/uninstall', {
    method: 'POST',
    body: { id },
    signal,
  })
}
