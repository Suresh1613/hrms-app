import * as echarts from 'echarts'
import 'echarts/theme/v5.js' // ECharts 6: keep the v5 default layout (legend/grid positions) the pages were designed for
import { useEffect, useRef } from 'react'
import { PALETTE, useTheme } from '../lib/theme'

/** Thin ECharts wrapper (no extra dependency) that follows the light/dark theme. */
export function EChart({ option, height = 280, onClick }: { option: echarts.EChartsOption; height?: number; onClick?: (p: any) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)
  const { theme } = useTheme()
  useEffect(() => {
    if (!ref.current) return
    chart.current = echarts.init(ref.current, 'v5', { renderer: 'canvas' })
    const ro = new ResizeObserver(() => chart.current?.resize())
    ro.observe(ref.current)
    return () => {
      ro.disconnect()
      chart.current?.dispose()
    }
  }, [])
  useEffect(() => {
    const dark = theme === 'dark'
    const ink = dark ? '#ededed' : '#171717'
    const muted = dark ? 'rgba(237,237,237,0.55)' : 'rgba(23,23,23,0.5)'
    chart.current?.setOption(
      {
        backgroundColor: 'transparent',
        textStyle: { color: ink, fontFamily: 'Inter, Segoe UI, sans-serif', fontSize: 11 },
        color: PALETTE,
        tooltip: {
          backgroundColor: dark ? '#141414' : '#fffcf6', borderColor: dark ? '#252525' : '#eee6db', borderWidth: 1,
          textStyle: { color: ink, fontSize: 12 }, extraCssText: 'border-radius:12px;box-shadow:0 18px 38px -20px rgba(0,0,0,.35);',
        },
        legend: { textStyle: { color: muted }, icon: 'roundRect', itemWidth: 10, itemHeight: 3 },
        ...option,
      },
      true,
    )
  }, [option, theme])
  useEffect(() => {
    if (!onClick || !chart.current) return
    chart.current.on('click', onClick)
    return () => {
      chart.current?.off('click', onClick)
    }
  }, [onClick])
  return <div ref={ref} style={{ height, width: '100%' }} />
}
