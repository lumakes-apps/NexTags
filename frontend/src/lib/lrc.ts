// LRC 歌詞解析與批次編輯。
// 編輯操作只改動被選到的那幾行，其他行（標頭、空行、無時間碼的文字）原樣保留，
// 所以切換進階模式、位移幾行時間，不會把整份歌詞重新排版。

const LINE_TIMES = /^(?:\[\d+:\d{1,2}(?:[.:]\d{1,3})?\])+/
const TIME_TAG = /\[(\d+):(\d{1,2})(?:([.:])(\d{1,3}))?\]/g
// Enhanced LRC 的逐字時間碼：不解析，但位移時要跟著移，免得和行時間對不上
const WORD_TAG = /<(\d+):(\d{1,2})(?:([.:])(\d{1,3}))?>/g
const OFFSET_TAG = /^\[offset:\s*([+-]?\d+)\s*\]$/i

export interface LrcLine {
    /** 在原文中的行號（從 0 起算） */
    index: number
    /** 毫秒，依原文順序；同一句歌詞可以有多個時間（重複的副歌） */
    times: number[]
    text: string
}

export interface ParsedLrc {
    lines: LrcLine[]
    /** [offset:] 標頭，毫秒；正值代表歌詞提早出現 */
    offset: number
}

const splitLines = (text: string) => text.split(/\r?\n/)
const newlineOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n')

function toMs(min: string, sec: string, frac = '') {
    return (Number(min) * 60 + Number(sec)) * 1000 + (frac ? Math.round(Number(`0.${frac}`) * 1000) : 0)
}

/** 依原本的小數位數輸出，讓位移後的時間碼和原文風格一致 */
function formatTime(ms: number, fracDigits: number, sep: string) {
    const totalSec = Math.floor(ms / 1000)
    const min = String(Math.floor(totalSec / 60)).padStart(2, '0')
    const sec = String(totalSec % 60).padStart(2, '0')
    if (!fracDigits) return `${min}:${sec}`
    const frac = String(Math.floor((ms % 1000) / 10 ** (3 - fracDigits))).padStart(fracDigits, '0')
    return `${min}:${sec}${sep}${frac}`
}

/** 給畫面顯示用：mm:ss.xx */
export const formatDisplayTime = (ms: number) => formatTime(Math.max(0, ms), 2, '.')

export function parseLrc(text: string): ParsedLrc {
    const lines: LrcLine[] = []
    let offset = 0
    splitLines(text).forEach((raw, index) => {
        const line = raw.trim()
        const offsetMatch = line.match(OFFSET_TAG)
        if (offsetMatch) {
            offset = Number(offsetMatch[1])
            return
        }
        const prefix = line.match(LINE_TIMES)?.[0]
        if (!prefix) return
        const times = [...prefix.matchAll(TIME_TAG)].map(m => toMs(m[1], m[2], m[4]))
        lines.push({ index, times, text: line.slice(prefix.length) })
    })
    return { lines, offset }
}

/**
 * 依播放位置找出目前唱到的那一行（回傳原文行號，還沒開始則為 null）。
 * 會套用 [offset:]。
 */
export function activeLineAt(parsed: ParsedLrc, positionMs: number): number | null {
    let best: { time: number; index: number } | null = null
    for (const line of parsed.lines) {
        for (const t of line.times) {
            const effective = t - parsed.offset
            if (effective <= positionMs && (!best || effective >= best.time)) best = { time: effective, index: line.index }
        }
    }
    return best?.index ?? null
}

/** 時間戳的識別字：原文行號＋該行第幾個 */
export const cueKey = (line: number, slot: number) => `${line}:${slot}`

/**
 * 把指定的時間戳（cueKey）前後移動 deltaMs；同一句重複的副歌可以只移其中一次。
 * 只有一個時間戳的行，逐字時間碼 <mm:ss.xx> 會跟著移，免得和行時間對不上。
 * 任何一個時間會變成負數時整批不套用，回傳 null。
 */
export function shiftCues(text: string, keys: Iterable<string>, deltaMs: number): string | null {
    const targets = new Set(keys)
    const rows = splitLines(text)
    const updates = new Map<number, string>()
    for (const line of parseLrc(text).lines) {
        const slots = line.times.map((_, slot) => targets.has(cueKey(line.index, slot)))
        if (!slots.some(Boolean)) continue
        if (line.times.some((t, slot) => slots[slot] && t + deltaMs < 0)) return null
        const moveWords = line.times.length === 1
        if (moveWords && [...line.text.matchAll(WORD_TAG)].some(m => toMs(m[1], m[2], m[4]) + deltaMs < 0)) return null

        const raw = rows[line.index]
        const lead = raw.length - raw.trimStart().length
        const body = raw.slice(lead)
        const prefix = body.match(LINE_TIMES)![0]
        let slot = 0
        const times = prefix.replace(TIME_TAG, (tag, min: string, sec: string, sep: string | undefined, frac: string | undefined) =>
            slots[slot++] ? `[${formatTime(toMs(min, sec, frac) + deltaMs, frac?.length ?? 0, sep ?? '.')}]` : tag)
        const words = moveWords
            ? body.slice(prefix.length).replace(WORD_TAG, (_m, min: string, sec: string, sep: string | undefined, frac: string | undefined) =>
                `<${formatTime(toMs(min, sec, frac) + deltaMs, frac?.length ?? 0, sep ?? '.')}>`)
            : body.slice(prefix.length)
        updates.set(line.index, raw.slice(0, lead) + times + words)
    }
    for (const [index, row] of updates) rows[index] = row
    return rows.join(newlineOf(text))
}

/** 替換某一行的歌詞文字，時間碼不動 */
export function setLineText(text: string, index: number, newText: string): string {
    const rows = splitLines(text)
    const raw = rows[index]
    const lead = raw.length - raw.trimStart().length
    const prefix = raw.slice(lead).match(LINE_TIMES)?.[0]
    if (prefix === undefined) return text
    rows[index] = raw.slice(0, lead) + prefix + newText.replace(/\r?\n/g, ' ')
    return rows.join(newlineOf(text))
}

export interface LrcCue {
    /** 原文行號 */
    line: number
    /** 該行第幾個時間戳 */
    slot: number
    time: number
}

/** 所有時間戳依時間排序（同一句重複的副歌會出現多次），打點時依這個順序前進 */
export function cuesOf(parsed: ParsedLrc): LrcCue[] {
    return parsed.lines
        .flatMap(l => l.times.map((time, slot) => ({ line: l.index, slot, time })))
        .sort((a, b) => a.time - b.time || a.line - b.line || a.slot - b.slot)
}

/** 把某一行第 slot 個時間戳改成 ms，小數位數沿用原本的寫法 */
export function setLineTime(text: string, index: number, slot: number, ms: number): string {
    const rows = splitLines(text)
    const raw = rows[index]
    const lead = raw.length - raw.trimStart().length
    const body = raw.slice(lead)
    const prefix = body.match(LINE_TIMES)?.[0]
    if (prefix === undefined) return text
    let n = 0
    const next = prefix.replace(TIME_TAG, (tag, _min, _sec, sep: string | undefined, frac: string | undefined) =>
        n++ === slot ? `[${formatTime(Math.max(0, Math.round(ms)), frac?.length ?? 0, sep ?? '.')}]` : tag)
    rows[index] = raw.slice(0, lead) + next + body.slice(prefix.length)
    return rows.join(newlineOf(text))
}
