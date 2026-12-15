import { t } from '../core/i18n'
import { store } from '../core/store'
import { ListGroup, ListItem, SectionHeader } from '../ui/components'

/** 设置页「工具服务」入口：打开整屏 MCP & Skills 管理页。 */
export function ToolsSection() {
  return (
    <>
      <SectionHeader title={t('工具服务')} />
      <ListGroup>
        <ListItem
          icon='cube'
          title='MCP & Skills'
          subtitle={t('管理 MCP、Skill、工具服务以及搜索/视觉/图片生成配置')}
          chevron
          onClick={() => store.openSheet({ kind: 'mcp-skills' })}
        />
      </ListGroup>
    </>
  )
}
