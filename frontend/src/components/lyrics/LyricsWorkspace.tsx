import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Pause, Play, Redo2, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { useModalDialog } from '@/lib/dialog'
import { useHistory } from '@/lib/useHistory'
import { activeLineAt, cueKey, cuesOf, formatDisplayTime, insertLine, isGap, parseLrc, remapCueKey, removeCues, setCueEnd, setCueStart, setLineText, setLineTime, shiftCues } from '@/lib/lrc'
import LyricsTimeline, { MAX_ZOOM, MIN_ZOOM, type TimelineCue } from '@/components/lyrics/LyricsTimeline'

interface Preview {
    audio_url: string
    duration: number
    peaks_per_second: number
    peaks: number[]
}

interface LyricsWorkspaceProps {
    path: string
    title: string
    artist: string
    initialLyrics: string
    onApply: (lyrics: string) => void
    onClose: () => void
}

const SPEEDS = [0.5, 0.75, 1]

const isTextField = (el: EventTarget | null) =>
    el instanceof HTMLElement && (el.matches('input:not([type=checkbox]):not([type=range]), textarea, select') || el.isContentEditable)

/**
 * 全螢幕歌詞工作區：音波時間軸、逐行列表、打點、批次位移、復原。
 * 編輯的是一份副本，「套用」才交回標籤編輯器，「取消」整個丟掉。
 */
export default function LyricsWorkspace({ path, title, artist, initialLyrics, onApply, onClose }: LyricsWorkspaceProps) {
    const id = useId()
    const { setRef } = useModalDialog(true)
    const history = useHistory(initialLyrics)
    const lyrics = history.value
    const audioRef = useRef<HTMLAudioElement>(null)
    const listRef = useRef<HTMLOListElement>(null)

    const [preview, setPreview] = useState<Preview | null>(null)
    const [previewError, setPreviewError] = useState<string | null>(null)
    const [attempt, setAttempt] = useState(0)
    const [positionMs, setPositionMs] = useState(0)
    const [playing, setPlaying] = useState(false)
    const [speed, setSpeed] = useState(1)
    const [zoom, setZoom] = useState(100)
    const [step, setStep] = useState('0.1')
    const [selected, setSelected] = useState<Set<string>>(new Set())
    // 下一次打點的時間戳；undefined＝從第一個開始，null＝已打到最後
    const [cursor, setCursor] = useState<string | null | undefined>(undefined)
    const [message, setMessage] = useState<string | null>(null)
    const [confirmDiscard, setConfirmDiscard] = useState(false)
    // 插入新的一句後，把焦點移到它的文字欄位
    const [focusLine, setFocusLine] = useState<number | null>(null)

    const parsed = useMemo(() => parseLrc(lyrics), [lyrics])
    const cues: TimelineCue[] = useMemo(() => {
        const text = new Map(parsed.lines.map(l => [l.index, l.text]))
        return cuesOf(parsed).map(c => ({ ...c, text: text.get(c.line) ?? '' }))
    }, [parsed])
    const active = activeLineAt(parsed, positionMs)
    const target = cursor === undefined ? cues[0] : cues.find(c => cueKey(c.line, c.slot) === cursor)
    const targetKey = target ? cueKey(target.line, target.slot) : null
    const dirty = lyrics !== initialLyrics
    const stepMs = Math.round(Number(step) * 1000)
    const stepValid = Number.isFinite(stepMs) && stepMs > 0
    const durationMs = (preview?.duration ?? 0) * 1000

    useEffect(() => {
        const controller = new AbortController()
        setPreviewError(null)
        fetch('/api/audios/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path }),
            signal: controller.signal,
        })
            .then(async res => {
                const body = await res.json()
                if (!res.ok) throw new Error(body.detail || '預覽產生失敗')
                setPreview(body)
            })
            .catch(err => {
                if (!controller.signal.aborted) setPreviewError(err instanceof Error ? err.message : '預覽產生失敗')
            })
        return () => controller.abort()
    }, [path, attempt])

    // timeupdate 一秒只約 4 次，播放中用 requestAnimationFrame 讓播放頭與高亮跟上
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

    useEffect(() => {
        if (audioRef.current) audioRef.current.playbackRate = speed
    }, [speed, preview])

    // 播放中把目前那一句捲到列表可見範圍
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
        if (focusLine === null) return
        const input = listRef.current?.querySelector<HTMLInputElement>(`[data-line="${focusLine}"] input[data-lyric]`)
        input?.focus()
        input?.select()
        setFocusLine(null)
    }, [focusLine])

    // 插入／刪除行之後行號會變，選取與打點位置跟著對應
    const remapKeys = (change: { inserted?: number; removed?: number[] }) => {
        setSelected(prev => new Set([...prev].flatMap(k => remapCueKey(k, change) ?? [])))
        setCursor(c => (typeof c === 'string' ? remapCueKey(c, change) ?? undefined : c))
    }

    const insertAt = (ms: number) => {
        const { text, index } = insertLine(lyrics, ms, '新的一句')
        history.set(text)
        remapKeys({ inserted: index })
        setSelected(new Set([cueKey(index, 0)]))
        setFocusLine(index)
    }

    const deleteSelected = () => {
        if (selected.size === 0) return
        const { text, removedRows } = removeCues(lyrics, selected)
        history.set(text)
        setCursor(c => (typeof c !== 'string' ? c : selected.has(c) ? undefined : remapCueKey(c, { removed: removedRows }) ?? undefined))
        setSelected(new Set())
    }

    const resize = (key: string, edge: 'start' | 'end', ms: number) => {
        if (edge === 'start') {
            history.set(setCueStart(lyrics, key, ms))
            return
        }
        const { text, inserted } = setCueEnd(lyrics, key, ms)
        history.set(text)
        if (inserted !== undefined) remapKeys({ inserted })
    }

    const seekTo = (ms: number) => {
        const audio = audioRef.current
        if (!audio) return
        audio.currentTime = Math.max(0, ms / 1000)
        setPositionMs(audio.currentTime * 1000)
    }

    const togglePlay = () => {
        const audio = audioRef.current
        if (!audio) return
        if (audio.paused) void audio.play()
        else audio.pause()
    }

    const stamp = () => {
        const audio = audioRef.current
        if (!audio || !target) return
        const next = cues[cues.indexOf(target) + 1]
        history.set(setLineTime(lyrics, target.line, target.slot, audio.currentTime * 1000 + parsed.offset))
        setCursor(next ? cueKey(next.line, next.slot) : null)
    }

    const shiftSelected = (deltaMs: number, group: string | null) => {
        if (selected.size === 0) return
        const next = shiftCues(lyrics, selected, deltaMs)
        if (next === null) {
            setMessage('有時間會變成負數，未套用')
            return
        }
        setMessage(null)
        history.set(next, group)
    }

    const select = (keys: string[], mode: 'replace' | 'toggle' | 'add') => {
        setSelected(prev => {
            if (mode === 'replace') return new Set(keys)
            const next = new Set(prev)
            for (const key of keys) {
                if (mode === 'toggle' && next.has(key)) next.delete(key)
                else next.add(key)
            }
            return next
        })
    }

    const lineKeys = (line: number) => (parsed.lines.find(l => l.index === line)?.times ?? []).map((_, slot) => cueKey(line, slot))
    const allKeys = cues.map(c => cueKey(c.line, c.slot))
    const allSelected = allKeys.length > 0 && allKeys.every(k => selected.has(k))

    const seekCue = (direction: 1 | -1) => {
        const times = cues.map(c => c.time - parsed.offset)
        const next = direction > 0
            ? times.find(t => t > positionMs + 50)
            : [...times].reverse().find(t => t < positionMs - 300)
        if (next !== undefined) seekTo(next)
    }

    const onKeyDown = (e: React.KeyboardEvent) => {
        const mod = e.metaKey || e.ctrlKey
        if (mod && e.key.toLowerCase() === 'z') {
            e.preventDefault()
            if (e.shiftKey) history.redo()
            else history.undo()
            return
        }
        if (isTextField(e.target)) return
        // 按鈕、勾選框上的空白鍵／Enter 交給瀏覽器（啟動該按鈕）
        if ((e.key === ' ' || e.key === 'Enter') && e.target instanceof HTMLElement && e.target.matches('button, input')) return
        const nudge = (stepValid ? stepMs : 0) * (e.shiftKey ? 10 : 1)
        const handled = (() => {
            switch (e.key) {
                case ' ': togglePlay(); return true
                case 'Enter': if (!e.repeat) stamp(); return true
                case 'ArrowLeft': if (nudge) shiftSelected(-nudge, `nudge:${[...selected].join()}`); return true
                case 'ArrowRight': if (nudge) shiftSelected(nudge, `nudge:${[...selected].join()}`); return true
                case '[': seekCue(-1); return true
                case ']': seekCue(1); return true
                case 'Escape': setSelected(new Set()); return true
                case 'i': if (mod) return false; insertAt(positionMs + parsed.offset); return true
                case 'Delete':
                case 'Backspace': deleteSelected(); return true
                case 'a': if (mod) { setSelected(new Set(allKeys)); return true } return false
                default: return false
            }
        })()
        if (handled) e.preventDefault()
    }

    const activeIndex = active === null ? -1 : parsed.lines.findIndex(l => l.index === active)
    const current = activeIndex >= 0 ? parsed.lines[activeIndex] : null
    const upcoming = parsed.lines[activeIndex + 1] ?? null

    return (
        <dialog
            ref={setRef}
            aria-labelledby={`${id}-title`}
            onKeyDown={onKeyDown}
            // Esc 用來清除選取，不關閉工作區（避免誤按丟掉修改）
            onCancel={e => { if (e.target === e.currentTarget) e.preventDefault() }}
            className="m-0 h-dvh max-h-none w-dvw max-w-none border-0 bg-gray-50 p-0 backdrop:bg-black/40"
        >
            <div className="flex h-full flex-col">
                <header className="flex items-center gap-3 border-b bg-white px-4 py-2">
                    <div className="min-w-0">
                        <h2 id={`${id}-title`} className="truncate font-semibold">歌詞工作區：{title}</h2>
                        <p className="truncate text-sm text-gray-500">{artist}</p>
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                        <Button variant="ghost" size="sm" onClick={history.undo} disabled={!history.canUndo} aria-label="復原" title="復原（⌘Z）">
                            <Undo2 className="size-4" />
                        </Button>
                        <Button variant="ghost" size="sm" onClick={history.redo} disabled={!history.canRedo} aria-label="重做" title="重做（⌘⇧Z）">
                            <Redo2 className="size-4" />
                        </Button>
                        {confirmDiscard ? (
                            <>
                                <span className="text-sm text-red-600">確定放棄這次的修改？</span>
                                <Button variant="outline" size="sm" onClick={() => setConfirmDiscard(false)}>繼續編輯</Button>
                                <Button variant="destructive" size="sm" onClick={onClose}>放棄修改</Button>
                            </>
                        ) : (
                            <>
                                <Button variant="outline" size="sm" onClick={() => (dirty ? setConfirmDiscard(true) : onClose())}>取消</Button>
                                <Button size="sm" onClick={() => { onApply(lyrics); onClose() }}>套用歌詞</Button>
                            </>
                        )}
                    </div>
                </header>

                <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                    <section aria-label="歌詞列表" className="flex min-h-0 flex-col border-r bg-white">
                        <div className="flex items-center gap-3 border-b px-3 py-2 text-sm">
                            <label className="flex items-center gap-1.5">
                                <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(allKeys))} />
                                全選
                            </label>
                            <span className="text-gray-500">已選 {selected.size} 個時間</span>
                            {message && <span role="alert" className="text-red-600">{message}</span>}
                            <div className="ml-auto flex items-center gap-2">
                                <Button variant="outline" size="sm" onClick={() => insertAt(positionMs + parsed.offset)} title="在播放頭的位置插入一句（I）">插入一句</Button>
                                <Button variant="outline" size="sm" onClick={deleteSelected} disabled={selected.size === 0} title="刪除選取的時間（Delete）">刪除</Button>
                            </div>
                        </div>
                        {parsed.lines.length === 0 ? (
                            <p className="p-4 text-sm text-gray-500">沒有偵測到 LRC 時間碼（例如 [00:12.34]）。請先在一般編輯貼上帶時間碼的歌詞。</p>
                        ) : (
                            <ol ref={listRef} aria-label="歌詞時間軸" className="min-h-0 flex-1 divide-y overflow-y-auto">
                                {parsed.lines.map(line => {
                                    const keys = lineKeys(line.index)
                                    const count = keys.filter(k => selected.has(k)).length
                                    return (
                                        <li
                                            key={line.index}
                                            data-line={line.index}
                                            aria-current={line.index === active ? 'true' : undefined}
                                            className={`flex items-center gap-2 px-3 py-1 ${line.index === active ? 'bg-blue-50' : ''}`}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={count === keys.length}
                                                ref={el => { if (el) el.indeterminate = count > 0 && count < keys.length }}
                                                onChange={() => select(keys, count === keys.length ? 'toggle' : 'add')}
                                                aria-label={`選取第 ${line.index + 1} 行`}
                                            />
                                            <div className="flex shrink-0 flex-col">
                                                {line.times.map((t, slot) => {
                                                    const key = cueKey(line.index, slot)
                                                    return (
                                                        <button
                                                            key={slot}
                                                            type="button"
                                                            onClick={() => { seekTo(t - parsed.offset); setCursor(key) }}
                                                            className={`rounded px-0.5 font-mono text-xs hover:underline ${selected.has(key) ? 'text-blue-800 font-semibold' : 'text-blue-600'} ${key === targetKey ? 'bg-amber-100 ring-1 ring-amber-400' : ''}`}
                                                            aria-label={`從 ${formatDisplayTime(t)} 播放${key === targetKey ? '（下一個打點位置）' : ''}`}
                                                        >
                                                            {formatDisplayTime(t)}
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                            <input
                                                data-lyric
                                                value={line.text}
                                                placeholder="（空白：上一句在這裡結束）"
                                                onChange={e => history.set(setLineText(lyrics, line.index, e.target.value), `text:${line.index}`)}
                                                aria-label={`第 ${line.index + 1} 行歌詞`}
                                                className={`min-w-0 flex-1 rounded bg-transparent px-1.5 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${line.index === active ? 'font-medium' : ''}`}
                                            />
                                        </li>
                                    )
                                })}
                            </ol>
                        )}
                    </section>

                    <section aria-label="目前歌詞" className="flex min-h-0 flex-col justify-between p-6">
                        <div className="space-y-4">
                            <p className="text-3xl font-semibold leading-snug text-gray-900">{current?.text || '…'}</p>
                            <p className="text-xl text-gray-400">{upcoming?.text ?? ''}</p>
                        </div>
                        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-gray-500">
                            <dt><kbd>空白鍵</kbd></dt><dd>播放／暫停</dd>
                            <dt><kbd>Enter</kbd></dt><dd>打點：把目前時間寫進下一個時間戳</dd>
                            <dt><kbd>← →</kbd></dt><dd>選取的時間提前／延後一個步進（按住 Shift 為 10 倍）</dd>
                            <dt><kbd>[ ]</kbd></dt><dd>跳到上一句／下一句</dd>
                            <dt><kbd>I</kbd></dt><dd>在播放頭插入一句（時間軸空白處按兩下也可以）</dd>
                            <dt><kbd>Delete</kbd></dt><dd>刪除選取的時間</dd>
                            <dt><kbd>⌘Z</kbd></dt><dd>復原（⌘⇧Z 重做）</dd>
                            <dt>時間軸</dt><dd>拖曳區塊移動、拉左右邊緣改開始／結束、Shift／⌘ 點選多選、空白處拖曳框選、Ctrl／⌘＋滾輪縮放</dd>
                        </dl>
                    </section>
                </div>

                <div className="flex flex-wrap items-center gap-3 border-t bg-white px-4 py-2 text-sm">
                    <Button size="sm" onClick={togglePlay} disabled={!preview} aria-label={playing ? '暫停' : '播放'}>
                        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                    </Button>
                    <span className="font-mono tabular-nums">
                        {formatDisplayTime(positionMs)} / {formatDisplayTime(durationMs)}
                    </span>
                    <label htmlFor={`${id}-speed`} className="text-gray-500">速度</label>
                    <NativeSelect id={`${id}-speed`} value={speed} onChange={e => setSpeed(Number(e.target.value))} className="w-20">
                        {SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}
                    </NativeSelect>
                    <label htmlFor={`${id}-zoom`} className="text-gray-500">縮放</label>
                    <input
                        id={`${id}-zoom`}
                        type="range"
                        min={Math.log(MIN_ZOOM)}
                        max={Math.log(MAX_ZOOM)}
                        step="0.01"
                        value={Math.log(zoom)}
                        onChange={e => setZoom(Math.exp(Number(e.target.value)))}
                        className="w-28"
                    />
                    <span className="mx-1 h-5 w-px bg-gray-200" />
                    <label htmlFor={`${id}-step`} className="text-gray-500">步進</label>
                    <Input
                        id={`${id}-step`}
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={step}
                        onChange={e => setStep(e.target.value)}
                        className="h-9 w-20"
                    />
                    <span className="text-gray-500">秒</span>
                    <Button variant="outline" size="sm" disabled={!stepValid || selected.size === 0} onClick={() => shiftSelected(-stepMs, null)}>提前</Button>
                    <Button variant="outline" size="sm" disabled={!stepValid || selected.size === 0} onClick={() => shiftSelected(stepMs, null)}>延後</Button>
                    <span className="mx-1 h-5 w-px bg-gray-200" />
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={!target || !preview}
                        aria-describedby={`${id}-target`}
                        // click 要等放開才觸發，會讓每次打點都偏晚；改在按下的瞬間記錄
                        onPointerDown={e => { if (e.button === 0) stamp() }}
                        onKeyDown={e => {
                            if (e.key !== ' ' && e.key !== 'Enter') return
                            e.preventDefault()
                            e.stopPropagation()
                            if (!e.repeat) stamp()
                        }}
                        onClick={e => { if (e.detail === 0) stamp() }}
                    >
                        打點
                    </Button>
                    <span id={`${id}-target`} className="min-w-0 truncate text-gray-600">
                        {target
                            ? <>下一個：<span className="font-mono text-blue-600">{formatDisplayTime(target.time)}</span> {isGap(target.text) ? '（空白）' : target.text}</>
                            : '已經打到最後一句'}
                    </span>
                </div>

                <div className="relative">
                    {preview && (
                        <audio
                            ref={audioRef}
                            src={preview.audio_url}
                            preload="auto"
                            onPlay={() => setPlaying(true)}
                            onPause={() => setPlaying(false)}
                            onEnded={() => setPlaying(false)}
                            onSeeked={e => setPositionMs(e.currentTarget.currentTime * 1000)}
                            onTimeUpdate={e => { if (!playing) setPositionMs(e.currentTarget.currentTime * 1000) }}
                        />
                    )}
                    <LyricsTimeline
                        peaks={preview?.peaks ?? null}
                        peaksPerSecond={preview?.peaks_per_second ?? 100}
                        durationMs={durationMs}
                        cues={cues}
                        offset={parsed.offset}
                        selected={selected}
                        target={targetKey}
                        positionMs={positionMs}
                        playing={playing}
                        pxPerSecond={zoom}
                        onZoom={setZoom}
                        onSeek={seekTo}
                        onSelect={select}
                        onMove={delta => shiftSelected(delta, null)}
                        onResize={resize}
                        onInsert={insertAt}
                    />
                    {!preview && (
                        <div className="absolute inset-0 flex items-center justify-center gap-3 bg-white/80 text-sm text-gray-600">
                            {previewError ? (
                                <>
                                    <span role="alert" className="text-red-600">{previewError}</span>
                                    <Button variant="outline" size="sm" onClick={() => setAttempt(a => a + 1)}>重試</Button>
                                </>
                            ) : '正在準備預覽音檔與音波圖…（第一次開啟這首歌需要幾秒）'}
                        </div>
                    )}
                </div>
            </div>
        </dialog>
    )
}
