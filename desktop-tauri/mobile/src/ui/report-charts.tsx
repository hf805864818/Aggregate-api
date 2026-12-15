import { useId } from 'react'

/** 手机端报表轻量 SVG 图表：不引入 recharts 等大型库。 */

export const SLICE_COLORS: readonly string[] = [
  '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16',
  '#f97316', '#6366f1', '#14b8a6', '#eab308', '#a855f7', '#22c55e', '#0ea5e9', '#f43f5e',
]

export function sliceColor(index: number): string {
  if (index < 0) return '#94a3b8'
  return SLICE_COLORS[index % SLICE_COLORS.length]
}

export function heatColor(level: number): string {
  if (level <= 0) return 'var(--fc-inset)'
  const alpha = [0, 0.25, 0.45, 0.7, 1][Math.min(4, Math.max(1, level))]
  return `color-mix(in srgb, var(--fc-primary) ${Math.round(alpha * 100)}%, transparent)`
}

export type BarDatum = { key: string; label: string; value: number | null }

export function BarChartSvg({
  data,
  height = 132,
  selected,
  onSelect,
  formatValue,
  formatTick,
}: {
  data: BarDatum[]
  height?: number
  selected?: string | null
  onSelect?: (key: string) => void
  formatValue: (value: number) => string
  formatTick: (label: string) => string
}) {
  const width = 320
  const padLeft = 4
  const padRight = 4
  const padTop = 14
  const padBottom = 20
  const innerW = width - padLeft - padRight
  const innerH = height - padTop - padBottom
  if (!data.length) return null
  const max = Math.max(1, ...data.map(item => (item.value === null ? 0 : item.value)))
  const slot = innerW / data.length
  const barW = Math.max(1.5, Math.min(26, slot * 0.68))
  const tickEvery = Math.max(1, Math.ceil(data.length / 5))

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width='100%' height={height} role='img' style={{ display: 'block', overflow: 'visible' }}>
      {[0.25, 0.5, 0.75, 1].map(ratio => (
        <line
          key={ratio}
          x1={padLeft}
          x2={width - padRight}
          y1={padTop + innerH * (1 - ratio)}
          y2={padTop + innerH * (1 - ratio)}
          stroke='var(--fc-divider)'
          strokeWidth={1}
          strokeDasharray='3 3'
        />
      ))}
      <line x1={padLeft} x2={width - padRight} y1={padTop + innerH} y2={padTop + innerH} stroke='var(--fc-divider)' strokeWidth={1} />
      {data.map((item, index) => {
        const x = padLeft + slot * index + (slot - barW) / 2
        const value = item.value === null ? 0 : item.value
        const h = item.value === null ? 0 : Math.max(value > 0 ? 2 : 0, (value / max) * innerH)
        const active = selected === item.key
        return (
          <g key={item.key} onClick={() => onSelect?.(item.key)} style={{ cursor: onSelect ? 'pointer' : 'default' }}>
            <rect x={padLeft + slot * index} y={padTop} width={slot} height={innerH} fill='transparent' />
            {item.value === null ? (
              <rect x={x} y={padTop + innerH - 2} width={barW} height={2} fill='var(--fc-divider)' rx={1} />
            ) : (
              <rect
                x={x}
                y={padTop + innerH - h}
                width={barW}
                height={h}
                rx={Math.min(4, barW / 2)}
                fill={active ? 'var(--fc-primary)' : 'var(--fc-primary)'}
                fillOpacity={active ? 1 : 0.72}
              />
            )}
          </g>
        )
      })}
      {data.map((item, index) => (
        (index % tickEvery === 0 || index === data.length - 1) ? (
          <text
            key={`t-${item.key}`}
            x={padLeft + slot * index + slot / 2}
            y={height - 5}
            fontSize={9}
            textAnchor={index === 0 ? 'start' : index === data.length - 1 ? 'end' : 'middle'}
            fill='var(--fc-text-tertiary)'
          >
            {formatTick(item.label)}
          </text>
        ) : null
      ))}
      {selected && data.some(item => item.key === selected && item.value !== null) ? (() => {
        const index = data.findIndex(item => item.key === selected)
        const item = data[index]
        const cx = padLeft + slot * index + slot / 2
        const text = formatValue(item.value as number)
        const anchor = index < data.length / 2 ? 'start' : 'end'
        const tx = anchor === 'start' ? Math.min(width - 4, Math.max(4, cx - 6)) : Math.max(4, Math.min(width - 4, cx + 6))
        return (
          <text x={tx} y={11} fontSize={10} fontWeight={700} textAnchor={anchor} fill='var(--fc-text)'>
            {text}
          </text>
        )
      })() : null}
    </svg>
  )
}

export type LineSeries = {
  key: string
  color: string
  values: (number | null)[]
}

export function LineChartSvg({
  labels,
  series,
  height = 132,
  selectedIndex,
  onSelectIndex,
}: {
  labels: string[]
  series: LineSeries[]
  height?: number
  selectedIndex?: number | null
  onSelectIndex?: (index: number) => void
}) {
  const width = 320
  const padTop = 10
  const padBottom = 18
  const innerW = width - 8
  const innerH = height - padTop - padBottom
  const count = labels.length
  if (!count) return null
  const xOf = (index: number) => (count === 1 ? 4 + innerW / 2 : 4 + (innerW * index) / (count - 1))
  const scaleOf = (values: (number | null)[]) => {
    const max = Math.max(1e-9, ...values.map(value => (value === null ? 0 : value)))
    return (value: number | null) => (value === null ? null : padTop + innerH - (value / max) * innerH)
  }
  const tickEvery = Math.max(1, Math.ceil(count / 5))

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width='100%' height={height} role='img' style={{ display: 'block' }}
      onClick={e => {
        if (!onSelectIndex) return
        const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
        if (!rect.width) return
        const x = ((e.clientX - rect.left) / rect.width) * width
        const index = count === 1 ? 0 : Math.round(((x - 4) / innerW) * (count - 1))
        onSelectIndex(Math.max(0, Math.min(count - 1, index)))
      }}
    >
      {[0.25, 0.5, 0.75, 1].map(ratio => (
        <line key={ratio} x1={4} x2={width - 4} y1={padTop + innerH * (1 - ratio)} y2={padTop + innerH * (1 - ratio)}
          stroke='var(--fc-divider)' strokeWidth={1} strokeDasharray='3 3' />
      ))}
      <line x1={4} x2={width - 4} y1={padTop + innerH} y2={padTop + innerH} stroke='var(--fc-divider)' strokeWidth={1} />
      {series.map(item => {
        const yOf = scaleOf(item.values)
        const segments: string[] = []
        let current: string[] = []
        item.values.forEach((value, index) => {
          const y = yOf(value)
          if (y === null) {
            if (current.length) segments.push(current.join(' '))
            current = []
            return
          }
          current.push(`${current.length ? 'L' : 'M'}${xOf(index).toFixed(1)},${y.toFixed(1)}`)
        })
        if (current.length) segments.push(current.join(' '))
        return (
          <g key={item.key}>
            {segments.map((d, index) => (
              <path key={index} d={d} fill='none' stroke={item.color} strokeWidth={2} strokeLinejoin='round' strokeLinecap='round' />
            ))}
            {item.values.map((value, index) => {
              const y = yOf(value)
              if (y === null) return null
              if (selectedIndex === index) {
                return <circle key={index} cx={xOf(index)} cy={y} r={3.2} fill={item.color} stroke='var(--fc-card)' strokeWidth={1} />
              }
              if (count <= 24) return <circle key={index} cx={xOf(index)} cy={y} r={1.3} fill={item.color} />
              return null
            })}
          </g>
        )
      })}
      {selectedIndex !== null && selectedIndex !== undefined && selectedIndex >= 0 && selectedIndex < count ? (
        <line x1={xOf(selectedIndex)} x2={xOf(selectedIndex)} y1={padTop} y2={padTop + innerH} stroke='var(--fc-text-tertiary)' strokeWidth={1} strokeDasharray='2 2' />
      ) : null}
      {labels.map((label, index) => (
        (index % tickEvery === 0 || index === count - 1) ? (
          <text key={`${label}-${index}`} x={xOf(index)} y={height - 4} fontSize={9}
            textAnchor={index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle'} fill='var(--fc-text-tertiary)'>
            {label}
          </text>
        ) : null
      ))}
    </svg>
  )
}

export function DonutSvg({
  slices,
  centerTitle,
  centerSub,
  size = 148,
}: {
  slices: Array<{ key: string; percentage: number; color: string }>
  centerTitle: string
  centerSub?: string
  size?: number
}) {
  const radius = 42
  const circumference = 2 * Math.PI * radius
  let offset = 0
  return (
    <svg viewBox='0 0 100 100' width={size} height={size} role='img' style={{ display: 'block', flexShrink: 0 }}>
      <circle cx='50' cy='50' r={radius} fill='none' stroke='var(--fc-inset)' strokeWidth={14} />
      {slices.map(slice => {
        const length = Math.max(0, slice.percentage) * circumference
        const dash = `${length.toFixed(2)} ${(circumference - length).toFixed(2)}`
        const el = (
          <circle
            key={slice.key}
            cx='50'
            cy='50'
            r={radius}
            fill='none'
            stroke={slice.color}
            strokeWidth={14}
            strokeDasharray={dash}
            strokeDashoffset={-offset}
            transform='rotate(-90 50 50)'
          />
        )
        offset += length
        return el
      })}
      <text x='50' y={centerSub ? '48' : '53'} textAnchor='middle' fontSize={12} fontWeight={700} fill='var(--fc-text)'>
        {centerTitle}
      </text>
      {centerSub ? (
        <text x='50' y='61' textAnchor='middle' fontSize={8} fill='var(--fc-text-tertiary)'>
          {centerSub}
        </text>
      ) : null}
    </svg>
  )
}

/** 极简水平占比条（列表行复用）。 */
export function ShareMeter({ value }: { value: number }) {
  const width = Math.max(2, Math.min(100, value))
  return (
    <div style={{ height: 5, borderRadius: 999, background: 'var(--fc-inset)', overflow: 'hidden' }}>
      <div style={{ width: `${width}%`, height: '100%', borderRadius: 999, background: 'var(--fc-primary)' }} />
    </div>
  )
}
