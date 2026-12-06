import { useCallback, useState } from 'react'

interface History<T> {
    past: T[]
    present: T
    future: T[]
    /** 上一次變更的分組；同組的連續變更（例如在同一行打字）合併成一步復原 */
    group: string | null
}

const LIMIT = 200

/** 可復原／重做的狀態 */
export function useHistory<T>(initial: T) {
    const [history, setHistory] = useState<History<T>>({ past: [], present: initial, future: [], group: null })

    const set = useCallback((value: T, group: string | null = null) => {
        setHistory(h => {
            if (Object.is(value, h.present)) return h
            if (group !== null && group === h.group) return { ...h, present: value, future: [] }
            return { past: [...h.past, h.present].slice(-LIMIT), present: value, future: [], group }
        })
    }, [])

    const undo = useCallback(() => {
        setHistory(h => h.past.length === 0 ? h : {
            past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], group: null,
        })
    }, [])

    const redo = useCallback(() => {
        setHistory(h => h.future.length === 0 ? h : {
            past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), group: null,
        })
    }, [])

    return {
        value: history.present,
        set,
        undo,
        redo,
        canUndo: history.past.length > 0,
        canRedo: history.future.length > 0,
    }
}
