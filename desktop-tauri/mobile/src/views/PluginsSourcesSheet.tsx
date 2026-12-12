import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatRelativeTime } from '../core/format'
import { t } from '../core/i18n'
import {
  addPluginSource,
  deletePluginSource,
  describePluginSourceError,
  fetchPluginSources,
  refreshAllPluginSources,
  refreshPluginSource,
  updatePluginSource,
  type PluginSource,
  type PluginSourceAction,
} from '../core/plugins-sources'
import { describePluginStoreError, type PluginStoreFailure } from '../core/plugin-store'
import { pushBackHandler, store } from '../core/store'
import {
  CommonScaffold,
  CommonSwitch,
  EmptyBlock,
  ListGroup,
  SectionHeader,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import type { ProviderWriteProps } from './ProviderPluginsSection'

/**
 * 插件商店 → 提供商插件 → **插件源**（自定义源管理）。
 *
 * ── 这是什么 ────────────────────────────────────────────────────
 * 桌面端「插件页」能管自定义插件源：加一个 `index.json` 地址，网关按目录格式拉取，
 * 源里的插件就出现在目录里。手机端原来只能**看**源里的条目，改不了源本身 ——
 * 这个全屏层把增删改刷补齐。
 *
 * ── 为什么是整屏覆盖层而不是 BottomSheet ────────────────────────
 * 与 `PluginStoreView` 同一条理由：内容里有「添加表单 + 源列表 + 逐条错误」三段，
 * 抽屉高度和键盘（添加表单要打字）会互相拉扯。这里用 `position: fixed` 覆盖层，
 * 内部仍是 `CommonScaffold`，返回手势与其它页面一致；z-index 比商店那层高一级，
 * 关掉它回到商店，而不是回到桌面。
 *
 * ── 只读身份 ────────────────────────────────────────────────────
 * `role=user` 的 Key 能 GET `/api/plugins/sources`（网关只放行 `GET /api/plugins*`），
 * 所以源列表**照样能看**；加 / 改 / 删 / 刷四个写动作走 `writeProps`：锁定态下
 * 按钮保持禁用观感但仍可点，点了去登录（或首启时去创建管理员）—— 与商店里
 * 其它写按钮同一套引导，不在这里另立一套。
 *
 * ── 「添加成功、但拉取失败」是一种正常结果 ──────────────────────
 * `POST /api/plugins/sources` 存完源会立刻拉一次，失败只写进 `refreshError`：
 * 源**已经存下**了。所以这里把它画成一条黄色提示（「源已添加，但这次拉取失败：…」），
 * 不是红色「添加失败」—— 后者会让人反复重填同一个地址。
 */

/** 正在跑的写动作（同一时刻只允许一个：四个接口改的是同一份 config）。 */
type BusyState = { kind: PluginSourceAction; id?: string } | null

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function busyText(busy: BusyState): string {
  if (!busy) return ''
  switch (busy.kind) {
    case 'add':
      return t('正在添加插件源…')
    case 'update':
      return t('正在保存…')
    case 'delete':
      return t('正在删除插件源…')
    default:
      return t('正在刷新插件源…')
  }
}

export function PluginsSourcesSheet({
  open,
  onClose,
  writeProps,
  locked,
  onGoLogin,
  onSourcesChanged,
}: {
  open: boolean
  onClose: () => void
  /** 写按钮属性（可写 → 执行；锁定 → 去登录；探测中 → 不动作）。 */
  writeProps: (action: () => void) => ProviderWriteProps
  /**
   * 外层判定的「不可写」。
   *
   * 两个控件不吃 `writeProps`，必须自己判：**每行的启停开关**（`CommonSwitch`
   * 只受 `busy` 约束，点一下直接 PATCH `/api/plugins/sources`）和**顶栏「全部刷新」**
   * （`TonalIconButton` 同理）。旧代码这两处完全绕过了写权限判定，只读身份一点
   * 就把服务端撞成 403 —— 而界面上还画着「可以点」。
   */
  locked: boolean
  /** 动作失败且需要重新登录时的出口（与商店页其它位置同一个入口）。 */
  onGoLogin: () => void
  /** 源有变化（增 / 删 / 启停 / 刷新成功）时通知外层重拉目录。 */
  onSourcesChanged: () => void
}) {
  const [sources, setSources] = useState<PluginSource[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<PluginStoreFailure | null>(null)
  /**
   * 这屏对当前身份**不开放**（读路径 403）。
   *
   * 安全侧把 `role=user` 的读豁免收窄成显式路径表后，`GET /api/plugins/sources`
   * 不在表里 —— 源列表含用户自填的 URL，不该给只读 Key 看。这是有意为之，不是
   * 故障：所以这里不画红字错误，画「需要管理员会话或管理员 Key」+ 登录入口。
   * 与上面 `locked`（写动作被挡）的区别只是**读**也被挡了，视觉与下一步一致。
   */
  const [accessDenied, setAccessDenied] = useState(false)
  const [busy, setBusy] = useState<BusyState>(null)
  const [actionError, setActionError] = useState<PluginStoreFailure | null>(null)
  /** 中性提示（源已加好但这次没拉到 / 刷新完成）。 */
  const [notice, setNotice] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [draft, setDraft] = useState({ name: '', url: '', enabled: true })

  const load = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) setLoading(true)
    setListError(null)
    try {
      const list = await fetchPluginSources(signal)
      if (signal?.aborted) return
      setSources(list)
      setAccessDenied(false)
    } catch (error) {
      if (isAbort(error)) return
      const failure = describePluginStoreError(error)
      if (failure.status === 401 || failure.status === 403) {
        // 只读身份 / 会话过期：服务端有意不给看，按「锁定态」处理，别报错。
        // 401 也归进来：这一页的唯一出路同样是「用管理员账号登录」，而请求是
        // `quiet` 的（见 `core/plugins-sources.ts`），全局拦截不会替我们把人送去登录。
        setAccessDenied(true)
        setSources([])
      } else {
        setAccessDenied(false)
        setListError(failure)
      }
    } finally {
      if (!signal?.aborted && !silent) setLoading(false)
    }
  }, [])

  /** 打开时拉一次；关掉时把一次性状态清干净（下次进来不该看到上一次的红条）。 */
  useEffect(() => {
    if (!open) {
      setActionError(null)
      setNotice('')
      setConfirmDelete(null)
      return
    }
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [open, load])

  /**
   * Android 返回键：这一层开着的时候，把「关掉插件源」压进返回键拦截栈。
   *
   * 不压的话，返回键会落到 `App` 的 `closeSheet()` 上 —— 那是**整个商店**关掉，
   * 源管理里填了一半的「名称 / 地址」表单连同这一层一起消失，用户回来得重填。
   * 压了之后第一次返回只回商店，源列表也在。
   *
   * `onClose` 是父层每次渲染新建的箭头函数，所以经 ref 取最新那份；压栈本身只在
   * `open` 变 true 时发生一次。
   */
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })
  useEffect(() => {
    if (!open) return undefined
    return pushBackHandler(() => onCloseRef.current())
  }, [open])

  const canSubmit = draft.name.trim().length > 0 && draft.url.trim().length > 0 && !busy

  /** 加一个源。服务端存完立刻拉一次，`refreshError` 是那一次的结果。 */
  const runAdd = async (): Promise<void> => {
    if (!canSubmit) return
    setBusy({ kind: 'add' })
    setActionError(null)
    setNotice('')
    try {
      const result = await addPluginSource(draft.name.trim(), draft.url.trim())
      // 表单先清空再谈结果：成功要清（别让用户以为没提交），部分成功更要清
      // （否则他会照着同一份内容再点一次「添加」，撞上「地址已存在」）。
      setDraft({ name: '', url: '', enabled: true })
      if (result.source && draft.enabled === false) {
        // `POST` 没有 enabled 字段（服务端一律按启用存），要停用就紧跟一次 PATCH。
        try {
          const patched = await updatePluginSource(result.source.id, { enabled: false })
          if (patched.source) {
            setSources(prev => prev.map(item => (item.id === patched.source!.id ? patched.source! : item)))
          }
        } catch (error) {
          if (!isAbort(error)) setActionError(describePluginSourceError(error, 'update'))
        }
      }
      if (result.refreshError) {
        setNotice(t('插件源已添加，但这次拉取失败：{reason}', { reason: result.refreshError }))
      } else {
        store.toast(t('已添加插件源 {name}', { name: result.source?.name || draft.name.trim() }), 'success')
      }
      await load(undefined, true)
      onSourcesChanged()
    } catch (error) {
      if (isAbort(error)) return
      setActionError(describePluginSourceError(error, 'add'))
    } finally {
      setBusy(null)
    }
  }

  /** 删一个源（二次确认在行内展开，不用弹窗）。 */
  const runDelete = async (source: PluginSource): Promise<void> => {
    if (busy) return
    setBusy({ kind: 'delete', id: source.id })
    setActionError(null)
    setNotice('')
    try {
      await deletePluginSource(source.id)
      setConfirmDelete(null)
      store.toast(t('已删除插件源 {name}', { name: source.name }), 'success')
      await load(undefined, true)
      onSourcesChanged()
    } catch (error) {
      if (isAbort(error)) return
      setActionError(describePluginSourceError(error, 'delete'))
    } finally {
      setBusy(null)
    }
  }

  /** 刷一个源。失败只影响这个源（服务端保留上一次成功的快照）。 */
  const runRefreshOne = async (source: PluginSource): Promise<void> => {
    if (busy) return
    setBusy({ kind: 'refresh', id: source.id })
    setActionError(null)
    setNotice('')
    try {
      const result = await refreshPluginSource(source.id)
      if (result.refreshError) {
        setNotice(t('刷新「{name}」失败：{reason}', { name: source.name, reason: result.refreshError }))
      } else {
        store.toast(t('已刷新「{name}」', { name: source.name }), 'success')
      }
      await load(undefined, true)
      onSourcesChanged()
    } catch (error) {
      if (isAbort(error)) return
      setActionError(describePluginSourceError(error, 'refresh'))
    } finally {
      setBusy(null)
    }
  }

  /** 刷全部源（`refresh_all`：自定义源 + 社区目录一起）。 */
  const runRefreshAll = async (): Promise<void> => {
    // 顶栏按钮不吃 `writeProps`，锁定时必须自己先挡住 —— 否则只读身份一点
    // 就是一发写请求，服务端回 403，界面却什么都没有。
    if (locked) return onGoLogin()
    if (busy) return
    setBusy({ kind: 'refresh' })
    setActionError(null)
    setNotice('')
    try {
      const list = await refreshAllPluginSources()
      setSources(list)
      const failed = list.filter(item => item.error)
      if (failed.length > 0) {
        setNotice(t('{count} 个插件源刷新失败，展开对应条目看原因', { count: failed.length }))
      } else {
        store.toast(t('已刷新全部插件源'), 'success')
      }
      onSourcesChanged()
    } catch (error) {
      if (isAbort(error)) return
      setActionError(describePluginSourceError(error, 'refresh'))
    } finally {
      setBusy(null)
    }
  }

  /** 启停一个源。停用后目录里它的条目立刻消失（服务端不再给 `plugins`）。 */
  const runToggle = async (source: PluginSource, enabled: boolean): Promise<void> => {
    // 开关本身不是 `writeProps` 那种按钮：`CommonSwitch` 只认 `busy`，所以
    // 「只读身份点开关」这条路径必须在这里拦。拦住之后走同一个去登录出口，
    // 与加 / 改 / 删 / 刷四个按钮的引导一致。
    if (locked) return onGoLogin()
    if (busy) return
    setBusy({ kind: 'update', id: source.id })
    setActionError(null)
    setNotice('')
    try {
      const result = await updatePluginSource(source.id, { enabled })
      if (result.source) {
        const next = result.source
        setSources(prev => prev.map(item => (item.id === next.id ? next : item)))
      }
      if (result.refreshError) {
        setNotice(t('已保存，但这次拉取失败：{reason}', { reason: result.refreshError }))
      }
      await load(undefined, true)
      onSourcesChanged()
    } catch (error) {
      if (isAbort(error)) return
      setActionError(describePluginSourceError(error, 'update'))
    } finally {
      setBusy(null)
    }
  }

  /* ─── 渲染 ─────────────────────────────────────────── */

  const renderSource = (source: PluginSource) => {
    const pending = busy && busy.id === source.id ? busy.kind : null
    const disabled = Boolean(busy)
    const countText = source.enabled
      ? t('{count} 个条目', { count: source.entryCount })
      : t('已停用（不参与目录）')
    const checkedText = source.checkedAt
      ? t('最近刷新 {time}', { time: formatRelativeTime(source.checkedAt) })
      : t('还没有成功拉取过')

    return (
      <div key={source.id} className='fc-plugin-source-card'>
        <div className='fc-plugin-source-head'>
          <span className='fc-plugin-row-name'>{source.name}</span>
          {source.enabled ? (
            <TonalChip tone='success'>{t('已启用')}</TonalChip>
          ) : (
            <TonalChip>{t('已停用')}</TonalChip>
          )}
          {source.checking ? <TonalChip tone='primary'>{t('拉取中')}</TonalChip> : null}
          {source.error ? <TonalChip tone='warning'>{t('拉取失败')}</TonalChip> : null}
          <span className='fc-plugin-source-toggle'>
            <CommonSwitch
              checked={source.enabled}
              disabled={disabled}
              locked={locked}
              onChange={next => void runToggle(source, next)}
            />
          </span>
        </div>

        {/* 地址是用户自己填的那一串，照抄不改写（写错了要能一眼认出来）。 */}
        <div className='fc-plugin-source-url fc-mono'>{source.url}</div>

        <div className='fc-plugin-row-foot'>
          <span className='fc-plugin-row-source'>{countText}</span>
          <span className='fc-plugin-row-source'>{checkedText}</span>
          <span className='fc-plugin-row-state'>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={disabled}
              {...writeProps(() => void runRefreshOne(source))}
            >
              {pending === 'refresh' ? t('刷新中…') : t('刷新')}
            </button>
            {confirmDelete === source.id ? (
              <>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  disabled={disabled}
                  {...writeProps(() => void runDelete(source))}
                >
                  {pending === 'delete' ? t('删除中…') : t('确认删除')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={disabled}
                  onClick={() => setConfirmDelete(null)}
                >
                  {t('取消')}
                </button>
              </>
            ) : (
              <button
                type='button'
                className='fc-btn is-danger is-sm is-pill'
                disabled={disabled}
                {...writeProps(() => setConfirmDelete(source.id))}
              >
                {t('删除')}
              </button>
            )}
          </span>
        </div>

        {source.error && source.reason ? (
          <div className='fc-plugin-source-reason'>
            <GlyphIcon name='alert' size={13} />
            <span>{source.reason}</span>
          </div>
        ) : null}
      </div>
    )
  }

  const renderBody = () => {
    /*
      读路径 403：整屏换成中性说明 + 登录入口。
      这不是错误 —— 服务端有意不给只读 Key 看源地址，所以不打红字、不给「重试」
      （重试永远是同一个 403），只给下一步：用管理员账号登录。
    */
    if (accessDenied) {
      return (
        <EmptyBlock
          icon='shield'
          title={t('这些设置需要管理员会话或管理员 Key')}
          description={t('插件源地址属于全局插件配置，不对只读 Key 开放；用管理员账号登录后即可查看与修改。')}
          action={
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              onClick={onGoLogin}
            >
              {t('用管理员账号登录')}
            </button>
          }
        />
      )
    }
    if (listError && sources.length === 0) {
      return (
        <EmptyBlock
          icon='alert'
          title={listError.message}
          description={listError.detail || undefined}
          action={
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={loading}
              onClick={() => void load()}
            >
              {t('重试')}
            </button>
          }
        />
      )
    }
    return (
      <>
        {/*
          已有数据时失败不能整屏换成错误块（那会把「上一次成功拉到的源」藏起来，
          用户还可能以为源没了），但原来这里干脆什么都不画 —— 刷新失败后旧列表
          仍在屏上，看起来就像刷新成功了。折中：顶部补一行错误，列表保留。
        */}
        {listError && sources.length > 0 ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>
              <div>{listError.message}</div>
              {listError.detail ? (
                <div className='fc-plugin-error-detail'>{listError.detail}</div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className='fc-plugin-note'>
          {t('自定义源是一个 index.json 地址，网关按目录格式拉取；添加后会立刻拉一次。')}
        </div>

        <ListGroup>
          <div className='fc-plugin-source-form'>
            <label className='fc-plugin-source-label'>
              {t('名称')}
              <input
                className='fc-input'
                value={draft.name}
                placeholder={t('例如：我的插件源')}
                onChange={event => setDraft(prev => ({ ...prev, name: event.target.value }))}
              />
            </label>
            <label className='fc-plugin-source-label'>
              {t('地址')}
              <input
                className='fc-input fc-mono'
                value={draft.url}
                inputMode='url'
                autoCapitalize='off'
                autoCorrect='off'
                spellCheck={false}
                placeholder='https://example.com/plugins/index.json'
                onChange={event => setDraft(prev => ({ ...prev, url: event.target.value }))}
              />
            </label>
            <div className='fc-plugin-source-form-foot'>
              <span className='fc-plugin-note'>{t('添加后启用')}</span>
              <CommonSwitch
                checked={draft.enabled}
                disabled={Boolean(busy)}
                onChange={next => setDraft(prev => ({ ...prev, enabled: next }))}
              />
              {/* 锁定态仍可点（点了去登录）：`writeProps` 会把 onClick 换掉，
                  这里只负责「表单没填完不动作」。`style` 交给 writeProps 统一给，
                  自己再写一遍会把那道禁用观感盖掉。 */}
              <button
                type='button'
                className='fc-btn is-primary is-sm is-pill'
                disabled={!canSubmit}
                {...writeProps(() => void runAdd())}
              >
                {busy?.kind === 'add' ? t('添加中…') : t('添加')}
              </button>
            </div>
          </div>
        </ListGroup>

        {actionError ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>
              <div>{actionError.message}</div>
              {actionError.detail ? (
                <div className='fc-plugin-error-detail'>{actionError.detail}</div>
              ) : null}
              {actionError.needsLogin ? (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  style={{ marginTop: 8 }}
                  onClick={onGoLogin}
                >
                  {t('去登录')}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {notice ? <div className='fc-plugin-note'>{notice}</div> : null}

        <SectionHeader
          title={t('当前插件源')}
          trailing={
            sources.length > 0 ? (
              <span className='fc-plugin-block-count'>{t('共 {count} 个', { count: sources.length })}</span>
            ) : null
          }
        />

        {loading && sources.length === 0 ? (
          <EmptyBlock icon='globe' title={t('正在读取插件源…')} />
        ) : sources.length === 0 ? (
          <EmptyBlock
            icon='globe'
            title={t('还没有自定义插件源')}
            description={t('官方与社区目录始终可用；自定义源用来加第三方维护的插件目录')}
          />
        ) : (
          <div className='fc-plugin-source-list'>{sources.map(renderSource)}</div>
        )}

        {busy ? <div className='fc-plugin-note'>{busyText(busy)}</div> : null}
      </>
    )
  }

  if (!open) return null

  const scaffold = (
    <div className='fc-plugin-sources-overlay'>
      <CommonScaffold
        title={t('插件源')}
        onBack={onClose}
        actions={
          <TonalIconButton
            icon='refresh'
            label={busy?.kind === 'refresh' ? t('刷新中') : t('全部刷新')}
            disabled={Boolean(busy)}
            onClick={() => void runRefreshAll()}
          />
        }
      >
        {renderBody()}
      </CommonScaffold>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(scaffold, document.body) : scaffold
}
