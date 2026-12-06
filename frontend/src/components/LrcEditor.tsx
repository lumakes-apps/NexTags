import { useEffect, useMemo, useRef, useState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { activeLineAt, cuesOf, formatDisplayTime, parseLrc, setLineText, setLineTime, shiftLines, type LrcCue } from '@/lib/lrc'

interface LrcEditorProps {
    value: string
    onChange: (value: string) => void
    audioSrc: string
}

const SPEEDS = [0.5, 0.75, 1]

/** LRC 進階編輯：邊聽邊看目前唱到哪一句、逐行改字、批次前後移動時間 */
export default function LrcEditor({ value, onChange, audioSrc }: LrcEditorProps) {
    const id = useId()
    const audioRef = useRef<HTMLAudioElement>(null)
    const listRef = useRef<HTMLOListElement>(null)
    const [positionMs, setPositionMs] = useState(0)
    const [playing, setPlaying] = useState(false)
    const [speed, setSpeed] = useState(1)
    const [selected, setSelected] = useState<Set<number>>(new Set())
    const [shiftSeconds, setShiftSeconds] = useState('0.5')
    const [shiftError, setShiftError] = useState<string | null>(null)
    // 下一次打點要寫入的時間戳；undefined 代表從第一個開始，null 代表已打到最後
    const [cursor, setCursor] = useState<Pick<LrcCue, 'line' | 'slot'> | null | undefined>(undefined)

    const parsed = useMemo(() => parseLrc(value), [value])
    const active = activeLineAt(parsed, positionMs)
    const cues = useMemo(() => cuesOf(parsed), [parsed])
    const target = cursor === undefined ? cues[0] : cues.find(c => c.line === cursor?.line && c.slot === cursor?.slot)
    const targetLine = target && parsed.lines.find(l => l.index === target.line)

    // timeupdate 一秒只觸發約 4 次，播放中改用 requestAnimationFrame 讓高亮跟得上
    useEffect(() => {
        if (!playing) return
        let frame = 0
        const tick = () => {
            if (audioRef.current) setPositionMs(audioRef.current.currentTime * 1000)
            frame = requestAnimationFrame(tick)
        }
        frame = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(frame)
    }, [playing])

    // 播放中把目前那一句捲到清單可見範圍（只捲清單本身，不帶動整個編輯器）
    useEffect(() => {
        const list = listRef.current
        if (!playing || active === null || !list) return
        const row = list.querySelector<HTMLElement>(`[data-line="${active}"]`)
        if (!row) return
        const top = row.offsetTop - list.offsetTop
        if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTo({ top: top - list.clientHeight / 3, behavior: 'smooth' })
        }
    }, [active, playing])

    useEffect(() => {
        if (audioRef.current) audioRef.current.playbackRate = speed
    }, [speed])

    const seekTo = (ms: number) => {
        const audio = audioRef.current
        if (!audio) return
        audio.currentTime = Math.max(0, ms / 1000)
        setPositionMs(audio.currentTime * 1000)
    }

    const toggle = (index: number) => {
        setSelected(prev => {
            const next = new Set(prev)
            if (next.has(index)) next.delete(index)
            else next.add(index)
            return next
        })
    }

    const allSelected = parsed.lines.length > 0 && selected.size === parsed.lines.length
    const toggleAll = () => setSelected(allSelected ? new Set() : new Set(parsed.lines.map(l => l.index)))

    const shift = (direction: 1 | -1) => {
        const seconds = Number(shiftSeconds)
        if (!Number.isFinite(seconds) || seconds <= 0) {
            setShiftError('請輸入大於 0 的秒數')
            return
        }
        const next = shiftLines(value, selected, direction * Math.round(seconds * 1000))
        if (next === null) {
            setShiftError('有時間會變成負數，未套用')
            return
        }
        setShiftError(null)
        onChange(next)
    }

    // 打點：把目前播放時間寫進游標所在的時間戳，再依時間順序前進到下一個
    const stamp = () => {
        const audio = audioRef.current
        if (!audio || !target) return
        const ms = audio.currentTime * 1000 + parsed.offset
        const next = cues[cues.indexOf(target) + 1]
        onChange(setLineTime(value, target.line, target.slot, ms))
        setCursor(next ? { line: next.line, slot: next.slot } : null)
    }

    const isTarget = (line: number, slot: number) => target?.line === line && target.slot === slot

    return (
        <div className="space-y-3">
            <audio
                ref={audioRef}
                src={audioSrc}
                controls
                preload="metadata"
                className="w-full"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onSeeked={e => setPositionMs(e.currentTarget.currentTime * 1000)}
                onTimeUpdate={e => { if (!playing) setPositionMs(e.currentTarget.currentTime * 1000) }}
            />
            <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => seekTo(positionMs - 5000)} aria-label="倒退 5 秒">−5s</Button>
                <Button variant="outline" size="sm" onClick={() => seekTo(positionMs + 5000)} aria-label="快轉 5 秒">+5s</Button>
                <label className="ml-auto text-sm text-gray-500" htmlFor={`${id}-speed`}>速度</label>
                <NativeSelect
                    id={`${id}-speed`}
                    value={speed}
                    onChange={e => setSpeed(Number(e.target.value))}
                    className="w-20"
                >
                    {SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}
                </NativeSelect>
            </div>

            {parsed.lines.length > 0 && (
                <div className="space-y-1 rounded-md border bg-gray-50 p-2">
                    <div className="flex items-center gap-2">
                        <Button
                            size="sm"
                            disabled={!target}
                            aria-describedby={`${id}-stamp-target`}
                            // click 要等放開才觸發，會讓每次打點都晚一點；改在按下的瞬間記錄時間
                            onPointerDown={e => { if (e.button === 0) stamp() }}
                            onKeyDown={e => {
                                if (e.key !== ' ' && e.key !== 'Enter') return
                                e.preventDefault()
                                if (!e.repeat) stamp()
                            }}
                            // 輔助科技觸發的 click 沒有對應的按下事件（detail 為 0）
                            onClick={e => { if (e.detail === 0) stamp() }}
                        >
                            打點
                        </Button>
                        <p id={`${id}-stamp-target`} className="min-w-0 truncate text-sm">
                            {target && targetLine
                                ? <>下一個：<span className="font-mono text-blue-600">{formatDisplayTime(target.time)}</span> {targetLine.text}</>
                                : '已經打到最後一句'}
                        </p>
                    </div>
                    <p className="text-xs text-gray-500">播放時在每句開始唱的瞬間按「打點」，會把目前時間寫進這一句並跳到下一句；焦點在按鈕上時可以連按空白鍵或 Enter。點清單裡的時間可以跳回那一句重打。</p>
                </div>
            )}

            {parsed.lines.length === 0 ? (
                <p className="text-sm text-gray-500">沒有偵測到 LRC 時間碼（例如 [00:12.34]），請切回一般編輯輸入歌詞。</p>
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <label className="flex items-center gap-1.5">
                            <input type="checkbox" checked={allSelected} onChange={toggleAll} />
                            全選
                        </label>
                        <span className="text-gray-500">已選 {selected.size} 行</span>
                        <div className="ml-auto flex items-center gap-1.5">
                            <label className="sr-only" htmlFor={`${id}-shift`}>位移秒數</label>
                            <Input
                                id={`${id}-shift`}
                                type="number"
                                min="0"
                                step="0.1"
                                value={shiftSeconds}
                                onChange={e => setShiftSeconds(e.target.value)}
                                className="h-9 w-20"
                            />
                            <span className="text-gray-500">秒</span>
                            <Button variant="outline" size="sm" disabled={selected.size === 0} onClick={() => shift(-1)}>提前</Button>
                            <Button variant="outline" size="sm" disabled={selected.size === 0} onClick={() => shift(1)}>延後</Button>
                        </div>
                    </div>
                    {shiftError && <p role="alert" className="text-sm text-red-600">{shiftError}</p>}
                    {parsed.offset !== 0 && (
                        <p className="text-xs text-gray-500">歌詞含 [offset:{parsed.offset}]，播放高亮已套用；位移不會改動這個標頭。</p>
                    )}
                    <ol ref={listRef} aria-label="歌詞時間軸" className="max-h-96 overflow-y-auto rounded-md border divide-y">
                        {parsed.lines.map(line => (
                            <li
                                key={line.index}
                                data-line={line.index}
                                aria-current={line.index === active ? 'true' : undefined}
                                className={`flex items-center gap-2 px-2 py-1 ${line.index === active ? 'bg-blue-50' : ''}`}
                            >
                                <input
                                    type="checkbox"
                                    checked={selected.has(line.index)}
                                    onChange={() => toggle(line.index)}
                                    aria-label={`選取第 ${line.index + 1} 行`}
                                />
                                <div className="flex shrink-0 flex-col">
                                    {line.times.map((t, i) => (
                                        <button
                                            key={i}
                                            type="button"
                                            onClick={() => {
                                                seekTo(t - parsed.offset)
                                                setCursor({ line: line.index, slot: i })
                                            }}
                                            className={`rounded px-0.5 font-mono text-xs text-blue-600 hover:underline ${isTarget(line.index, i) ? 'bg-amber-100 ring-1 ring-amber-400' : ''}`}
                                            aria-label={`從 ${formatDisplayTime(t)} 播放${isTarget(line.index, i) ? '（下一個打點位置）' : ''}`}
                                        >
                                            {formatDisplayTime(t)}
                                        </button>
                                    ))}
                                </div>
                                <input
                                    value={line.text}
                                    onChange={e => onChange(setLineText(value, line.index, e.target.value))}
                                    aria-label={`第 ${line.index + 1} 行歌詞`}
                                    className={`min-w-0 flex-1 rounded px-1.5 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-transparent ${line.index === active ? 'font-medium' : ''}`}
                                />
                            </li>
                        ))}
                    </ol>
                </>
            )}
        </div>
    )
}
