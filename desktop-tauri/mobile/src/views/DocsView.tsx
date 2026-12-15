import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { fetchDocs, refreshDocs } from '../core/api-docs'
import {
  API_ENDPOINT_DEFS,
  PUBLIC_DOCS_SITE_ORIGIN,
  buildArticleMarkdown,
  findAdjacentDocEntry,
  flattenDocEntries,
  formatDocsSyncTime,
  parseBlocks,
  resolveApiEndpointUrl,
  resolveDocsImages,
  resolveGatewayOrigin,
  safeLink,
  searchDocEntries,
  type DocsApiResponse,
  type DocsBundle,
  type DocsFlatEntry,
  type DocsSyncMeta,
} from '../core/docs-model'
import { copyText } from '../core/format'
import { locale, t } from '../core/i18n'
import { openExternalUrl } from '../core/servers'
import { store, useStore } from '../core/store'
import { BottomSheet, CommonCard, ListGroup, ListItem, SearchField, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

function outcomeText(data: DocsApiResponse | null | undefined): { text: string; danger: boolean } | null {
  if (!data) return null
  if (data.error) return { text: t('检查文档更新失败：{error}', { error: data.error }), danger: true }
  if (data.updated) return { text: t('已从官网同步最新文档'), danger: false }
  return { text: t('当前文档已是最新版本'), danger: false }
}

function resolveDocImageSrc(src: string, dark: boolean): string {
  const theme = dark ? 'dark' : 'light'
  const themed = src.replace(/-(light|dark)(\.(?:webp|png|jpe?g))(\?.*)?$/i, `-${theme}$2$3`)
  if (/^https?:\/\//i.test(themed)) return themed
  if (themed.startsWith('/docs-images/')) return `${PUBLIC_DOCS_SITE_ORIGIN}${themed}`
  if (themed.startsWith('assets/docs/')) return `${PUBLIC_DOCS_SITE_ORIGIN}/${themed}`
  return themed
}

function renderInline(text: string, keyPrefix: string, onLink: (href: string) => void): ReactNode[] {
  const nodes: ReactNode[] = []
  const re = /(`+)([^`]+?)\1|\[([^\]]+)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    const key = `${keyPrefix}-${index++}`
    if (match[2] !== undefined) {
      nodes.push(
        <code key={key} className='docs-inline-code'>
          {match[2]}
        </code>,
      )
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const href = safeLink(match[4])
      if (href) {
        nodes.push(
          <a
            key={key}
            href={href}
            target='_blank'
            rel='noreferrer'
            className='docs-inline-link'
            onClick={event => {
              if (/^https?:/i.test(href)) {
                event.preventDefault()
                onLink(href)
              }
            }}
          >
            {renderInline(match[3], key, onLink)}
          </a>,
        )
      } else {
        nodes.push(match[3])
      }
    } else if (match[5] !== undefined) {
      nodes.push(<strong key={key}>{renderInline(match[5], key, onLink)}</strong>)
    } else if (match[6] !== undefined) {
      nodes.push(<del key={key}>{renderInline(match[6], key, onLink)}</del>)
    } else if (match[7] !== undefined) {
      nodes.push(<em key={key}>{renderInline(match[7], key, onLink)}</em>)
    }
    lastIndex = re.lastIndex
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

async function copyWithToast(text: string, label: string): Promise<void> {
  const ok = await copyText(text)
  if (ok) store.toast(t('已复制：{text}', { text: label }), 'success')
  else store.toast(t('复制失败，请手动选择复制'), 'danger')
}

function DocsMarkdown({
  markdown,
  dark,
  origin,
  onCopy,
}: {
  markdown: string
  dark: boolean
  origin: string
  onCopy: (text: string, label: string) => void
}) {
  const resolved = useMemo(() => resolveDocsImages(resolveGatewayOrigin(markdown || '', origin)), [markdown, origin])
  const blocks = useMemo(() => parseBlocks(resolved), [resolved])

  const openLink = (href: string) => {
    void openExternalUrl(href)
  }

  return (
    <div className='docs-md'>
      {blocks.map((block, index) => {
        const key = `b-${index}`
        switch (block.kind) {
          case 'heading':
            if (block.level <= 2) return <h2 key={key} className='docs-md-h2'>{renderInline(block.text, key, openLink)}</h2>
            if (block.level === 3) return <h3 key={key} className='docs-md-h3'>{renderInline(block.text, key, openLink)}</h3>
            return <h4 key={key} className='docs-md-h4'>{renderInline(block.text, key, openLink)}</h4>
          case 'paragraph':
            return <p key={key} className='docs-md-p'>{renderInline(block.text, key, openLink)}</p>
          case 'image':
            return (
              <figure key={key} className='docs-md-figure'>
                <img
                  src={resolveDocImageSrc(block.src, dark)}
                  alt={block.alt}
                  loading='lazy'
                  decoding='async'
                  onError={event => {
                    const img = event.currentTarget
                    const fallback = `${PUBLIC_DOCS_SITE_ORIGIN}/${block.src.replace(/^\/+/, '')}`
                    if (!img.src.endsWith(block.src) && img.src !== fallback) img.src = fallback
                  }}
                />
                {block.title || block.alt ? <figcaption>{block.title || block.alt}</figcaption> : null}
              </figure>
            )
          case 'hr':
            return <hr key={key} className='docs-md-hr' />
          case 'quote':
            return (
              <blockquote key={key} className='docs-md-quote'>
                {block.lines.map((line, li) => (
                  <p key={`${key}-q-${li}`}>{renderInline(line, `${key}-q-${li}`, openLink)}</p>
                ))}
              </blockquote>
            )
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul'
            return (
              <ListTag key={key} className='docs-md-list'>
                {block.items.map((item, li) => (
                  <li key={`${key}-li-${li}`}>
                    {item.split('\n').map((sub, si) => (
                      <span key={`${key}-li-${li}-${si}`}>
                        {si > 0 ? <br /> : null}
                        {renderInline(sub, `${key}-li-${li}-${si}`, openLink)}
                      </span>
                    ))}
                  </li>
                ))}
              </ListTag>
            )
          }
          case 'table':
            return (
              <div key={key} className='docs-md-table-wrap'>
                <table className='docs-md-table'>
                  <thead>
                    <tr>
                      {block.headers.map((header, hi) => (
                        <th key={`${key}-h-${hi}`}>{renderInline(header, `${key}-h-${hi}`, openLink)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-r-${ri}`}>
                        {block.headers.map((_, ci) => (
                          <td key={`${key}-r-${ri}-c-${ci}`}>
                            {renderInline(row[ci] ?? '', `${key}-r-${ri}-c-${ci}`, openLink)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case 'code': {
            const label = block.lang ? `${block.lang.toUpperCase()} ${t('示例')}` : t('代码示例')
            return (
              <div key={key} className='docs-md-code'>
                <div className='docs-md-code-head'>
                  <span className='fc-mono'>{block.lang || 'text'}</span>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => onCopy(block.code, label)}
                  >
                    {t('复制示例')}
                  </button>
                </div>
                <pre>
                  <code className='fc-mono'>{block.code}</code>
                </pre>
              </div>
            )
          }
        }
      })}
    </div>
  )
}

function ApiAddresses({ origin }: { origin: string }) {
  const rows = API_ENDPOINT_DEFS
  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>{t('接口地址')}</span>
        <TonalChip>{origin}</TonalChip>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {rows.map((endpoint, index) => {
          const groupChanged = index === 0 || endpoint.group !== rows[index - 1]?.group
          const url = resolveApiEndpointUrl(origin, endpoint.path)
          return (
            <div key={endpoint.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {groupChanged && endpoint.group ? (
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--fc-text-tertiary)' }}>
                  {t(endpoint.group)}
                </div>
              ) : null}
              <div className='docs-endpoint'>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {endpoint.method ? (
                      <span className='fc-mono' style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--fc-primary)' }}>
                        {endpoint.method}
                      </span>
                    ) : null}
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t(endpoint.name)}</span>
                  </div>
                  <div className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>
                    {url}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                    {t(endpoint.note)}
                  </div>
                </div>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  onClick={() => void copyWithToast(url, t(endpoint.name))}
                  aria-label={t('复制地址')}
                >
                  <GlyphIcon name='copy' size={13} />
                  <span>{t('复制地址')}</span>
                </button>
              </div>
            </div>
          )
        })}
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
        <div>{t('生成、编辑与对话接口共用网关 Key；鉴权规则、模型能力和请求示例可从文档目录查阅。')}</div>
        <div>
          {t('Anthropic / Gemini 官方 SDK、Claude Code 与 Gemini CLI 使用的根地址：')}
          <code className='fc-mono'>{origin}</code>
        </div>
      </div>
    </CommonCard>
  )
}

export function DocsView({ onClose }: { onClose: () => void }) {
  const { server, resolvedDark } = useStore()
  const origin = (server?.base || 'http://127.0.0.1:3065').replace(/\/+$/, '')
  const currentLocale = locale()
  const [bundle, setBundle] = useState<DocsBundle | null>(null)
  const [meta, setMeta] = useState<DocsSyncMeta | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [tocOpen, setTocOpen] = useState(false)
  const aliveRef = useRef(true)
  const seqRef = useRef(0)

  const applyResponse = (data: DocsApiResponse | null | undefined) => {
    if (!data) return
    if (data.bundle) setBundle(data.bundle)
    if (data.meta) setMeta(data.meta)
  }

  const load = async () => {
    const seq = ++seqRef.current
    setLoading(true)
    setError('')
    try {
      const data = await fetchDocs(currentLocale)
      if (!aliveRef.current || seq !== seqRef.current) return
      applyResponse(data)
      setError('')
    } catch (cause) {
      if (!aliveRef.current || seq !== seqRef.current) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (aliveRef.current && seq === seqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    aliveRef.current = true
    void load()
    return () => {
      aliveRef.current = false
      seqRef.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLocale])

  const handleRefresh = async () => {
    if (refreshing || loading) return
    setRefreshing(true)
    try {
      const data = await refreshDocs(currentLocale)
      if (!aliveRef.current) return
      applyResponse(data)
      setError('')
      const outcome = outcomeText(data)
      if (outcome) store.toast(outcome.text, outcome.danger ? 'danger' : 'success')
    } catch (cause) {
      if (!aliveRef.current) return
      const message = cause instanceof Error ? cause.message : String(cause)
      store.toast(t('检查文档更新失败：{error}', { error: message }), 'danger')
    } finally {
      if (aliveRef.current) setRefreshing(false)
    }
  }

  const entries = useMemo(() => flattenDocEntries(bundle), [bundle])
  const sections = bundle?.sections || []
  const active = entries.find(entry => entry.page.id === selected) || entries[0]
  const activeSection = sections.find(section => section.id === active?.sectionId) || sections[0]
  const searching = query.trim().length > 0
  const searchResults = useMemo(() => searchDocEntries(entries, query), [entries, query])
  const adjacent = useMemo(
    () => (active ? findAdjacentDocEntry(entries, active.sectionId, active.page.id) : {}),
    [entries, active],
  )
  const activeMarkdown = useMemo(
    () => (active ? buildArticleMarkdown(active.page, origin) : ''),
    [active, origin],
  )
  const syncLabel = meta?.source === 'remote'
    ? (meta.syncedAt ? t('官网同步 · {time}', { time: formatDocsSyncTime(meta.syncedAt) }) : t('已同步官网文档'))
    : t('内置文档')

  const navigate = (pageId: string) => {
    setSelected(pageId)
    setQuery('')
    setTocOpen(false)
  }

  const switchSection = (sectionId: string) => {
    const first = entries.find(entry => entry.sectionId === sectionId)
    if (first) navigate(first.page.id)
  }

  const pageContent = (
    <div className='fc-docs-overlay'>
      <div className='fc-docs-topbar'>
        <button
          type='button'
          className='fc-tonal-icon-btn'
          style={{ width: 34, minWidth: 34, padding: 0, background: 'var(--fc-card)' }}
          onClick={onClose}
          aria-label={t('返回')}
        >
          <GlyphIcon name='arrow-left' size={18} />
        </button>
        <h1 className='fc-page-title' style={{ flex: 1 }}>{t('文档中心')}</h1>
        <div className='fc-tonal-btn-group'>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            disabled={refreshing || loading}
            onClick={() => void handleRefresh()}
          >
            {refreshing ? t('同步中…') : t('检查更新')}
          </button>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            onClick={() => setTocOpen(true)}
            disabled={entries.length === 0}
          >
            {t('文档目录')}
          </button>
        </div>
      </div>

      <div className='fc-docs-meta'>
        <span>{syncLabel}</span>
        {meta?.fallback ? (
          <span className='fc-docs-fallback'>{t('当前语言暂未完整翻译，文档正文已自动显示为英文。')}</span>
        ) : null}
        {meta?.lastError ? (
          <span style={{ color: 'var(--fc-danger)' }}>{meta.lastError}</span>
        ) : null}
      </div>

      <div className='fc-docs-search'>
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t('搜索文档、参数或接口…')}
        />
      </div>

      <main className='fc-docs-scroll'>
        {error ? (
          <div role='status' className='fc-docs-notice'>
            <span>{t('加载文档失败：{error}', { error })}</span>
            <button type='button' className='fc-btn is-sm is-pill' onClick={() => void load()}>
              {t('重试')}
            </button>
          </div>
        ) : null}

        {searching ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
              {t('找到 {count} 个章节', { count: searchResults.length })}
            </div>
            {searchResults.length === 0 ? (
              <CommonCard>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{t('没有找到匹配的文档')}</div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                  {t('试试接口路径、参数名或其他关键词。')}
                </div>
                <button type='button' className='fc-btn is-sm is-pill' onClick={() => setQuery('')}>
                  {t('清除搜索')}
                </button>
              </CommonCard>
            ) : (
              <ListGroup>
                {searchResults.map(entry => (
                  <ListItem
                    key={entry.page.id}
                    title={entry.page.title}
                    subtitle={`${entry.sectionTitle} / ${entry.groupTitle}`}
                    chevron
                    onClick={() => navigate(entry.page.id)}
                  />
                ))}
              </ListGroup>
            )}
          </div>
        ) : active ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {sections.length > 1 && activeSection ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }} role='group' aria-label={t('文档分类')}>
                {sections.map(section => (
                  <button
                    key={section.id}
                    type='button'
                    className={`fc-btn is-sm is-pill ${section.id === activeSection.id ? 'is-primary' : ''}`}
                    aria-pressed={section.id === activeSection.id}
                    onClick={() => switchSection(section.id)}
                  >
                    {section.title}
                  </button>
                ))}
              </div>
            ) : null}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {active.sectionTitle} / {active.groupTitle}
              </div>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                onClick={() => void copyWithToast(activeMarkdown, t('{title}（Markdown）', { title: active.page.title }))}
              >
                {t('复制 Markdown')}
              </button>
            </div>

            <div>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, lineHeight: 1.3 }}>{active.page.title}</h2>
              {active.page.description ? (
                <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {active.page.description}
                </p>
              ) : null}
              {active.page.path ? (
                <code className='fc-mono' style={{ display: 'inline-block', marginTop: 6, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                  {active.page.path}
                </code>
              ) : null}
            </div>

            {active.page.slot === 'addresses' ? <ApiAddresses origin={origin} /> : null}
            {active.page.slot !== 'addresses' ? (
              <div className='fc-docs-article'>
                <DocsMarkdown
                  markdown={active.page.markdown || ''}
                  dark={resolvedDark}
                  origin={origin}
                  onCopy={(text, label) => void copyWithToast(text, label)}
                />
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
              {adjacent.previous ? (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm'
                  style={{ flex: 1, justifyContent: 'flex-start', textAlign: 'left', height: 'auto', padding: '8px 12px' }}
                  onClick={() => navigate(adjacent.previous!.page.id)}
                >
                  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 10.5, color: 'var(--fc-text-tertiary)' }}>{t('上一章')}</span>
                    <span style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                      {adjacent.previous.page.title}
                    </span>
                  </span>
                </button>
              ) : <span style={{ flex: 1 }} />}
              {adjacent.next ? (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm'
                  style={{ flex: 1, justifyContent: 'flex-end', textAlign: 'right', height: 'auto', padding: '8px 12px' }}
                  onClick={() => navigate(adjacent.next!.page.id)}
                >
                  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 10.5, color: 'var(--fc-text-tertiary)' }}>{t('下一章')}</span>
                    <span style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                      {adjacent.next.page.title}
                    </span>
                  </span>
                </button>
              ) : <span style={{ flex: 1 }} />}
            </div>
          </div>
        ) : loading ? (
          <div style={{ padding: '32px 0', textAlign: 'center', fontSize: 13, color: 'var(--fc-text-secondary)' }}>
            {t('正在加载文档…')}
          </div>
        ) : (
          <CommonCard>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{t('文档暂不可用')}</div>
            <button type='button' className='fc-btn is-primary is-sm is-pill' onClick={() => void load()}>
              {t('重试')}
            </button>
          </CommonCard>
        )}
      </main>

      <BottomSheet
        open={tocOpen}
        title={t('文档目录')}
        onClose={() => setTocOpen(false)}
      >
        {sections.map(section => (
          <div key={section.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--fc-text-tertiary)' }}>{section.title}</div>
            {section.groups.map(group => (
              <div key={group.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{group.title}</div>
                <ListGroup>
                  {group.pages.map(page => (
                    <ListItem
                      key={page.id}
                      title={page.title}
                      subtitle={page.description}
                      trailing={page.id === active?.page.id ? <TonalChip tone='primary'>{t('已选')}</TonalChip> : undefined}
                      onClick={() => navigate(page.id)}
                    />
                  ))}
                </ListGroup>
              </div>
            ))}
          </div>
        ))}
      </BottomSheet>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(pageContent, document.body) : pageContent
}
