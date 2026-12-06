import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cueKey, formatDisplayTime, isGap, type LrcCue } from '@/lib/lrc'

export interface TimelineCue extends LrcCue {
    text: string
}

interface LyricsTimelineProps {
    peaks: number[] | null
    peaksPerSecond: number
    durationMs: number
    /** 依時間排序；time 是歌詞裡寫的時間（未套用 offset） */
    cues: TimelineCue[]
    offset: number
    selected: Set<string>
    target: string | null
    positionMs: number
    playing: boolean
    pxPerSecond: number
    onZoom: (pxPerSecond: number) => void
    onSeek: (ms: number) => void
    onSelect: (keys: string[], mode: 'replace' | 'toggle' | 'add') => void
    /** 拖曳放開時，把選取的時間戳一起移動 deltaMs */
    onMove: (deltaMs: number) => void
    /** 拉區塊左右邊緣：改開始時間，或改結束時間（插入／移動空白標記） */
    onResize: (key: string, edge: 'start' | 'end', ms: number) => void
    /** 在空白處按兩下：在該時間插入一句 */
    onInsert: (ms: number) => void
}

const RULER_H = 20
const WAVE_H = 96
const LANE_H = 44
export const MIN_ZOOM = 10
export const MAX_ZOOM = 1000
const TICKS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60]
const DRAG_THRESHOLD = 3

type Gesture =
    | { kind: 'drag'; startX: number; minTime: number; moved: boolean; key: string }
    | { kind: 'resize'; startX: number; key: string; edge: 'start' | 'end'; fromMs: number; minMs: number; maxMs: number; moved: boolean }
    | { kind: 'marquee'; startX: number; additive: boolean; inLane: boolean; moved: boolean }

const formatTick = (sec: number, step: number) => {
    const m = Math.floor(sec / 60)
    const s = sec - m * 60
    return `${m}:${s.toFixed(step < 1 ? 1 : 0).padStart(step < 1 ? 4 : 2, '0')}`
}

/** 音波圖＋歌詞區塊的時間軸：拖曳移動、Shift／⌘ 多選、空白處框選、Ctrl／⌘＋滾輪縮放 */
export default function LyricsTimeline(props: LyricsTimelineProps) {
    const { peaks, peaksPerSecond, durationMs, cues, offset, selected, target, positionMs, playing, pxPerSecond } = props
    const scrollerRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const [scrollLeft, setScrollLeft] = useState(0)
    const [width, setWidth] = useState(0)
    const [gesture, setGesture] = useState<Gesture | null>(null)
    const [pointerX, setPointerX] = useState(0)
    // 縮放時要固定不動的點：{ 時間（秒）, 在可視範圍中的 x }
    const zoomAnchor = useRef<{ time: number; x: number } | null>(null)
    const prevZoom = useRef(pxPerSecond)
    const propsRef = useRef(props)
    propsRef.current = props

    const totalWidth = Math.max(width, (durationMs / 1000) * pxPerSecond)
    const toX = (ms: number) => (ms / 1000) * pxPerSecond
    const contentX = (clientX: number) => {
        const el = scrollerRef.current!
        return clientX - el.getBoundingClientRect().left + el.scrollLeft
    }

    useLayoutEffect(() => {
        const el = scrollerRef.current
        if (!el) return
        const observer = new ResizeObserver(() => setWidth(el.clientWidth))
        observer.observe(el)
        setWidth(el.clientWidth)
        return () => observer.disconnect()
    }, [])

    // 縮放後維持錨點位置：滾輪縮放以滑鼠為準，其他（滑桿）以畫面中央為準
    useLayoutEffect(() => {
        const el = scrollerRef.current
        if (!el || prevZoom.current === pxPerSecond) return
        const anchor = zoomAnchor.current ?? { time: (el.scrollLeft + el.clientWidth / 2) / prevZoom.current, x: el.clientWidth / 2 }
        el.scrollLeft = anchor.time * pxPerSecond - anchor.x
        zoomAnchor.current = null
        prevZoom.current = pxPerSecond
        setScrollLeft(el.scrollLeft)
    }, [pxPerSecond])

    // 滾輪：Ctrl／⌘ 縮放（要攔下瀏覽器的頁面縮放，所以用非 passive 的原生監聽），一般滾輪左右捲動
    useEffect(() => {
        const el = scrollerRef.current
        if (!el) return
        const onWheel = (e: WheelEvent) => {
            const { pxPerSecond: zoom, onZoom } = propsRef.current
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault()
                const x = e.clientX - el.getBoundingClientRect().left
                const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * Math.exp(-e.deltaY * 0.002)))
                zoomAnchor.current = { time: (el.scrollLeft + x) / zoom, x }
                onZoom(next)
            } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.preventDefault()
                el.scrollLeft += e.deltaY
            }
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
    }, [])

    // 播放中播放頭跑出畫面時翻頁跟上（拖曳中不動）
    useEffect(() => {
        const el = scrollerRef.current
        if (!el || !playing || gesture) return
        const x = toX(positionMs)
        if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 24) el.scrollLeft = x - el.clientWidth * 0.1
    })

    // 只畫可視範圍：整首在高倍率下會超過 canvas 的寬度上限
    useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || !width) return
        const dpr = window.devicePixelRatio || 1
        const height = RULER_H + WAVE_H
        canvas.width = Math.round(width * dpr)
        canvas.height = Math.round(height * dpr)
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, width, height)

        const step = TICKS.find(t => t * pxPerSecond >= 70) ?? 60
        ctx.fillStyle = '#6b7280'
        ctx.strokeStyle = '#d1d5db'
        ctx.font = '11px ui-monospace, monospace'
        ctx.beginPath()
        for (let sec = Math.floor(scrollLeft / pxPerSecond / step) * step; sec * pxPerSecond <= scrollLeft + width; sec += step) {
            const x = Math.round(sec * pxPerSecond - scrollLeft) + 0.5
            ctx.moveTo(x, RULER_H - 6)
            ctx.lineTo(x, RULER_H)
            ctx.fillText(formatTick(sec, step), x + 3, 12)
        }
        ctx.stroke()

        if (!peaks?.length) return
        const mid = RULER_H + WAVE_H / 2
        ctx.fillStyle = '#93c5fd'
        for (let x = 0; x < width; x++) {
            const from = Math.floor(((scrollLeft + x) / pxPerSecond) * peaksPerSecond)
            const to = Math.max(from + 1, Math.floor(((scrollLeft + x + 1) / pxPerSecond) * peaksPerSecond))
            let peak = 0
            for (let i = from; i < to && i < peaks.length; i++) if (peaks[i] > peak) peak = peaks[i]
            const h = Math.max(1, peak * (WAVE_H / 2 - 4))
            ctx.fillRect(x, mid - h, 1, h * 2)
        }
    }, [peaks, peaksPerSecond, pxPerSecond, scrollLeft, width])

    const dragDeltaMs = gesture?.kind === 'drag' && gesture.moved
        ? Math.max(-gesture.minTime, ((pointerX - gesture.startX) / pxPerSecond) * 1000)
        : 0

    const resizeMs = gesture?.kind === 'resize' && gesture.moved
        ? Math.min(gesture.maxMs, Math.max(gesture.minMs, gesture.fromMs + ((pointerX - gesture.startX) / pxPerSecond) * 1000))
        : null

    // 空白標記（沒有文字的時間戳）不畫成區塊：上一句在那裡結束，留下空白
    const blocks = cues.flatMap((cue, i) => {
        if (isGap(cue.text)) return []
        const key = cueKey(cue.line, cue.slot)
        let start = cue.time - offset
        let end = i + 1 < cues.length ? cues[i + 1].time - offset : Math.max(durationMs, start + 2000)
        if (gesture?.kind === 'resize' && gesture.key === key && resizeMs !== null) {
            if (gesture.edge === 'start') start = resizeMs - offset
            else end = resizeMs - offset
        }
        const moving = selected.has(key) ? dragDeltaMs : 0
        return [{ key, cue, left: toX(start + moving), width: Math.max(4, toX(end - start)), moving: moving !== 0 }]
    })

    const onPointerDown = (e: React.PointerEvent) => {
        if (e.button !== 0) return
        const x = contentX(e.clientX)
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-cue]')?.dataset.cue
        const edge = (e.target as HTMLElement).closest<HTMLElement>('[data-edge]')?.dataset.edge as 'start' | 'end' | undefined
        e.currentTarget.setPointerCapture(e.pointerId)
        setPointerX(x)
        if (key && edge) {
            // 拉邊緣：開始不越過前一個時間戳，結束不越過下一句的開始
            const i = cues.findIndex(c => cueKey(c.line, c.slot) === key)
            const cue = cues[i]
            const next = cues[i + 1]
            const following = next && isGap(next.text) ? cues[i + 2] : next
            const end = next ? next.time : Math.max(durationMs + offset, cue.time + 2000)
            setGesture(edge === 'start'
                ? { kind: 'resize', startX: x, key, edge, fromMs: cue.time, minMs: i > 0 ? cues[i - 1].time + 100 : 0, maxMs: end - 100, moved: false }
                : { kind: 'resize', startX: x, key, edge, fromMs: end, minMs: cue.time + 100, maxMs: following ? following.time : Infinity, moved: false })
            return
        }
        if (key) {
            if (e.shiftKey || e.metaKey || e.ctrlKey) {
                props.onSelect([key], 'toggle')
                return
            }
            const keys = selected.has(key) ? selected : new Set([key])
            if (!selected.has(key)) props.onSelect([key], 'replace')
            const minTime = Math.min(...cues.filter(c => keys.has(cueKey(c.line, c.slot))).map(c => c.time))
            setGesture({ kind: 'drag', startX: x, minTime, moved: false, key })
        } else {
            const inLane = e.clientY - e.currentTarget.getBoundingClientRect().top > RULER_H + WAVE_H
            setGesture({ kind: 'marquee', startX: x, additive: e.shiftKey || e.metaKey || e.ctrlKey, inLane, moved: false })
        }
    }

    const onPointerMove = (e: React.PointerEvent) => {
        if (!gesture) return
        const x = contentX(e.clientX)
        setPointerX(x)
        if (!gesture.moved && Math.abs(x - gesture.startX) > DRAG_THRESHOLD) setGesture({ ...gesture, moved: true })
    }

    const onPointerUp = (e: React.PointerEvent) => {
        if (!gesture) return
        const x = contentX(e.clientX)
        if (gesture.kind === 'resize') {
            if (gesture.moved && resizeMs !== null) props.onResize(gesture.key, gesture.edge, Math.round(resizeMs))
        } else if (gesture.kind === 'drag') {
            if (gesture.moved && dragDeltaMs !== 0) props.onMove(Math.round(dragDeltaMs))
            // 在多選中點一下（沒拖）＝只選這一個
            else if (!gesture.moved && selected.size > 1) props.onSelect([gesture.key], 'replace')
        } else if (gesture.moved) {
            const [a, b] = [Math.min(gesture.startX, x), Math.max(gesture.startX, x)]
            const hits = blocks.filter(bl => bl.left < b && bl.left + bl.width > a).map(bl => bl.key)
            props.onSelect(hits, gesture.additive ? 'add' : 'replace')
        } else {
            props.onSeek(Math.max(0, (x / pxPerSecond) * 1000))
            if (gesture.inLane && !gesture.additive) props.onSelect([], 'replace')
        }
        setGesture(null)
    }

    const marquee = gesture?.kind === 'marquee' && gesture.moved
        ? { left: Math.min(gesture.startX, pointerX), width: Math.abs(pointerX - gesture.startX) }
        : null

    return (
        <div
            ref={scrollerRef}
            role="group"
            aria-label="時間軸"
            className="relative select-none overflow-x-auto overflow-y-hidden border-t bg-white"
            onScroll={e => setScrollLeft(e.currentTarget.scrollLeft)}
        >
            <div
                className="relative touch-none"
                style={{ width: totalWidth, height: RULER_H + WAVE_H + LANE_H + 8 }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => setGesture(null)}
                onDoubleClick={e => {
                    if ((e.target as HTMLElement).closest('[data-cue]')) return
                    props.onInsert(Math.max(0, (contentX(e.clientX) / pxPerSecond) * 1000 + offset))
                }}
            >
                <canvas
                    ref={canvasRef}
                    className="pointer-events-none absolute top-0"
                    style={{ left: scrollLeft, width, height: RULER_H + WAVE_H }}
                />
                <div className="absolute inset-x-0 border-t border-gray-100" style={{ top: RULER_H + WAVE_H }} />
                {blocks.map(({ key, cue, left, width: w, moving }) => (
                    <div
                        key={key}
                        data-cue={key}
                        title={`${formatDisplayTime(cue.time)} ${cue.text}`}
                        className={[
                            'absolute flex cursor-grab items-center overflow-hidden whitespace-nowrap rounded border px-1.5 text-xs',
                            selected.has(key) ? 'border-blue-600 bg-blue-500 text-white' : 'border-gray-300 bg-gray-50 text-gray-800 hover:bg-gray-100',
                            target === key ? 'ring-2 ring-amber-400' : '',
                            moving ? 'opacity-80 shadow' : '',
                        ].join(' ')}
                        style={{ left, width: w - 1, top: RULER_H + WAVE_H + 6, height: LANE_H - 8 }}
                    >
                        <span className="pointer-events-none truncate">{cue.text}</span>
                        {(['start', 'end'] as const).map(edge => (
                            <div
                                key={edge}
                                data-edge={edge}
                                aria-hidden
                                className={`absolute inset-y-0 w-1.5 cursor-ew-resize hover:bg-black/20 ${edge === 'start' ? 'left-0' : 'right-0'}`}
                            />
                        ))}
                    </div>
                ))}
                {marquee && (
                    <div
                        className="pointer-events-none absolute top-0 bottom-0 border border-blue-400 bg-blue-400/15"
                        style={marquee}
                    />
                )}
                <div
                    className="pointer-events-none absolute top-0 bottom-0 w-px bg-red-500"
                    style={{ left: toX(positionMs) }}
                />
            </div>
        </div>
    )
}
