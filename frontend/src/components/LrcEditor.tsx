import { useEffect, useMemo, useRef, useState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { activeLineAt, formatDisplayTime, parseLrc, setLineText, shiftLines } from '@/lib/lrc'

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

    const parsed = useMemo(() => parseLrc(value), [value])
    const active = activeLineAt(parsed, positionMs)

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
                                            onClick={() => seekTo(t - parsed.offset)}
                                            className="font-mono text-xs text-blue-600 hover:underline"
                                            aria-label={`從 ${formatDisplayTime(t)} 播放`}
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
