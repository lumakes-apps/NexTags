import { expect, test, type Page } from '@playwright/test'
import { activeLineAt, cuesOf, insertLine, parseLrc, remapCueKey, removeCues, setCueEnd, setCueStart, setLineText, setLineTime, shiftCues } from '../src/lib/lrc'

const LRC = [
    '[ti:晴天]',
    '[ar:周杰倫]',
    '',
    '[00:01.00]故事的小黃花',
    '[00:03.50][00:08.00]從出生那年就飄著',
    '[00:05.250]童年的盪鞦韆',
    '沒有時間碼的一行',
].join('\n')

test.describe('lrc parsing', () => {
    test('reads timed lines, repeated timestamps and keeps line numbers', () => {
        const { lines, offset } = parseLrc(LRC)
        expect(offset).toBe(0)
        expect(lines).toEqual([
            { index: 3, times: [1000], text: '故事的小黃花' },
            { index: 4, times: [3500, 8000], text: '從出生那年就飄著' },
            { index: 5, times: [5250], text: '童年的盪鞦韆' },
        ])
    })

    test('finds the active line, including repeated timestamps and offset', () => {
        const parsed = parseLrc(LRC)
        expect(activeLineAt(parsed, 500)).toBeNull()
        expect(activeLineAt(parsed, 1000)).toBe(3)
        expect(activeLineAt(parsed, 6000)).toBe(5)
        expect(activeLineAt(parsed, 9000)).toBe(4)
        const withOffset = parseLrc(`[offset:+500]\n${LRC}`)
        expect(activeLineAt(withOffset, 500)).toBe(4) // 1000 - 500 生效
    })

    test('shifting touches only the selected timestamps and keeps their precision', () => {
        const rows = shiftCues(LRC, ['4:0', '4:1', '5:0'], 1500)!.split('\n')
        expect(rows[3]).toBe('[00:01.00]故事的小黃花')
        expect(rows[4]).toBe('[00:05.00][00:09.50]從出生那年就飄著')
        expect(rows[5]).toBe('[00:06.750]童年的盪鞦韆')
        expect(rows.filter((_, i) => i !== 4 && i !== 5)).toEqual(LRC.split('\n').filter((_, i) => i !== 4 && i !== 5))
    })

    test('one occurrence of a repeated chorus line can move on its own', () => {
        expect(shiftCues(LRC, ['4:1'], -500)!.split('\n')[4]).toBe('[00:03.50][00:07.50]從出生那年就飄著')
    })

    test('shifting across a minute boundary and with CRLF line endings', () => {
        expect(shiftCues('[00:59.90]a\r\n[01:00.00]b', ['0:0'], 200)).toBe('[01:00.10]a\r\n[01:00.00]b')
    })

    test('refuses a shift that would go below zero', () => {
        expect(shiftCues(LRC, ['3:0'], -1001)).toBeNull()
        expect(shiftCues(LRC, ['3:0'], -1000)!.split('\n')[3]).toBe('[00:00.00]故事的小黃花')
    })

    test('word-level timestamps move with single-timestamp lines', () => {
        expect(shiftCues('[00:01.00]<00:01.00>故事<00:01.50>的', ['0:0'], 1000)).toBe('[00:02.00]<00:02.00>故事<00:02.50>的')
    })

    test('cues walk every timestamp in time order, repeated chorus lines included', () => {
        expect(cuesOf(parseLrc(LRC)).map(c => [c.line, c.slot])).toEqual([[3, 0], [4, 0], [5, 0], [4, 1]])
    })

    test('setting one timestamp keeps the others and the original precision', () => {
        const rows = setLineTime(setLineTime(LRC, 4, 1, 9876), 5, 0, 6000).split('\n')
        expect(rows[4]).toBe('[00:03.50][00:09.87]從出生那年就飄著')
        expect(rows[5]).toBe('[00:06.000]童年的盪鞦韆')
    })

    test('inserting puts the line in time order with the document precision', () => {
        const { text, index } = insertLine(LRC, 2000, '間奏')
        expect(index).toBe(4)
        expect(text.split('\n')[4]).toBe('[00:02.00]間奏')
        expect(insertLine(LRC, 500, 'a').index).toBe(3) // 比第一句早：放在第一句前面，標頭之後
        expect(insertLine('[00:01.000]a', 2000, '').text).toBe('[00:01.000]a\n[00:02.000]')
    })

    test('removing drops one timestamp, or the whole line when none are left', () => {
        const { text, removedRows } = removeCues(LRC, ['4:1', '3:0'])
        expect(removedRows).toEqual([3])
        expect(text.split('\n')[3]).toBe('[00:03.50]從出生那年就飄著')
    })

    test('cue keys follow inserted and removed lines', () => {
        expect(remapCueKey('5:0', { inserted: 4 })).toBe('6:0')
        expect(remapCueKey('3:0', { inserted: 4 })).toBe('3:0')
        expect(remapCueKey('5:0', { removed: [3] })).toBe('4:0')
        expect(remapCueKey('3:0', { removed: [3] })).toBeNull()
    })

    test('ending a line early inserts a gap marker, moves it, and removes it when lines touch again', () => {
        const song = '[00:01.00]a\n[00:05.00]b'
        const ended = setCueEnd(song, '0:0', 3000)
        expect(ended).toEqual({ text: '[00:01.00]a\n[00:03.00]\n[00:05.00]b', inserted: 1 })
        expect(setCueEnd(ended.text, '0:0', 4000).text).toBe('[00:01.00]a\n[00:04.00]\n[00:05.00]b')
        expect(setCueEnd(ended.text, '0:0', 9000).text).toBe(song) // 拉過下一句：重新接上
        expect(setCueEnd(song, '1:0', 8000).text).toBe('[00:01.00]a\n[00:05.00]b\n[00:08.00]') // 最後一句也能設結束
    })

    test('moving a start never crosses the neighbouring timestamps', () => {
        const song = '[00:01.00]a\n[00:05.00]b\n[00:09.00]c'
        expect(setCueStart(song, '1:0', 3000)).toBe('[00:01.00]a\n[00:03.00]b\n[00:09.00]c')
        expect(setCueStart(song, '1:0', 0)).toBe('[00:01.00]a\n[00:01.10]b\n[00:09.00]c')
        expect(setCueStart(song, '1:0', 99000)).toBe('[00:01.00]a\n[00:08.90]b\n[00:09.00]c')
    })

    test('replaces a line text without touching its timestamps', () => {
        expect(setLineText(LRC, 4, '從出生那年就飄著。').split('\n')[4]).toBe('[00:03.50][00:08.00]從出生那年就飄著。')
    })
})

const PATH = '/Music/B 人聲/Music/周杰倫/葉惠美/03 - 晴天.flac'
const PREVIEW_URL = '/api/audios/preview/0123456789abcdef0123456789abcdef01234567.mp3'

/** 10 秒靜音 WAV，讓播放器可以載入與拖曳 */
function silentWav(seconds = 10, rate = 8000) {
    const data = seconds * rate
    const buf = Buffer.alloc(44 + data, 0x80)
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + data, 4); buf.write('WAVE', 8)
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
    buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34)
    buf.write('data', 36); buf.writeUInt32LE(data, 40)
    return buf
}

async function openTagEditor(page: Page) {
    const song = {
        Title: '晴天', Artist: '周杰倫', Album: '葉惠美', TrackNumber: '3', MainFolder: 'B 人聲', FilePath: PATH,
        Genre: [], Language: 'chi', Favorite: 'False', Cover: '', Lyrics: LRC,
    }
    const calls = { saves: [] as Record<string, unknown>[], previews: [] as string[] }
    await page.route('**/api/**', async route => {
        const url = new URL(route.request().url())
        const endpoint = url.pathname.replace('/api/', '')
        if (url.pathname === PREVIEW_URL) {
            // 和後端 FileResponse 一樣回應 Range，瀏覽器才允許拖曳進度
            const wav = silentWav()
            const range = route.request().headers()['range']?.match(/bytes=(\d+)-(\d*)/)
            if (!range) {
                await route.fulfill({ body: wav, contentType: 'audio/wav', headers: { 'Accept-Ranges': 'bytes' } })
                return
            }
            const start = Number(range[1])
            const end = range[2] ? Number(range[2]) : wav.length - 1
            await route.fulfill({
                status: 206, body: wav.subarray(start, end + 1), contentType: 'audio/wav',
                headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${wav.length}` },
            })
            return
        }
        let response: unknown = { success: true }
        if (endpoint === 'audios') {
            response = { audio_files: [song], allow_folders: ['B 人聲'], supported_languages: { chi: '中文' },
                pagination: { current_page: 1, total_pages: 1, total_count: 1 } }
        } else if (endpoint === 'audios/preview') {
            calls.previews.push(route.request().postDataJSON().path)
            response = { key: 'k', audio_url: PREVIEW_URL, duration: 10, peaks_per_second: 100,
                peaks: Array.from({ length: 1000 }, (_, i) => Math.abs(Math.sin(i / 20))) }
        } else if (endpoint === 'tags/languages') {
            response = { chi: '中文' }
        } else if (endpoint === 'tags/tags' || endpoint === 'tags/artists' || endpoint === 'audios/pending-moves') {
            response = []
        } else if (endpoint === 'tools/pinyin') {
            response = { result: 'py' }
        } else if (endpoint === 'audios/move-preview') {
            response = { proposal: null }
        } else if (endpoint === 'audios/update') {
            calls.saves.push(route.request().postDataJSON())
            response = { success: true, message: '標籤已儲存' }
        }
        await route.fulfill({ json: response })
    })
    await page.goto('/')
    await page.locator('tbody tr').getByRole('button').click()
    await expect(page.getByRole('heading', { name: '編輯標籤' })).toBeVisible()
    return calls
}

async function openWorkspace(page: Page) {
    const calls = await openTagEditor(page)
    await page.getByRole('button', { name: '進階編輯' }).click()
    const workspace = page.getByRole('dialog', { name: '歌詞工作區：晴天' })
    await expect(workspace).toBeVisible()
    await expect(page.getByRole('button', { name: '播放', exact: true })).toBeEnabled()
    await page.waitForFunction(() => (document.querySelector('audio')?.seekable.length ?? 0) > 0)
    return { calls, workspace }
}

const setPlayback = (page: Page, seconds: number) =>
    page.locator('audio').evaluate((a: HTMLAudioElement, t) => { a.currentTime = t }, seconds)
const block = (page: Page, key: string) => page.locator(`[data-cue="${key}"]`)
const lyricsField = (page: Page) => page.getByRole('textbox', { name: '歌詞 (Lyrics)' })
const lyricRows = async (page: Page) => (await lyricsField(page).inputValue()).split('\n').slice(3, 6)

test('the workspace is offered only on large screens', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 })
    await openTagEditor(page)
    await expect(page.getByRole('button', { name: '進階編輯' })).toBeHidden()
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(page.getByRole('button', { name: '進階編輯' })).toBeVisible()
})

test('opening prepares the preview and lists timed lines', async ({ page }) => {
    const { calls, workspace } = await openWorkspace(page)
    expect(new Set(calls.previews)).toEqual(new Set([PATH])) // 開發模式的 StrictMode 會送兩次
    await expect(workspace.getByRole('list', { name: '歌詞時間軸' }).getByRole('listitem')).toHaveCount(3)
    await expect(page.locator('[data-cue]')).toHaveCount(4) // 副歌的第二次出現也是一個區塊
})

test('clicking a timestamp seeks, highlights the line and shows it large', async ({ page }) => {
    const { workspace } = await openWorkspace(page)
    await page.getByRole('button', { name: '從 00:05.25 播放' }).click()
    await expect(page.locator('li[aria-current="true"]')).toHaveAttribute('data-line', '5')
    await expect(workspace.getByRole('region', { name: '目前歌詞' })).toContainText('童年的盪鞦韆')
    await page.getByRole('button', { name: '從 00:08.00 播放' }).click()
    await expect(page.locator('li[aria-current="true"]')).toHaveAttribute('data-line', '4')
})

test('tapping stamps the current time and walks the cues in time order', async ({ page }) => {
    await openWorkspace(page)
    const tap = page.getByRole('button', { name: '打點', exact: true })
    await expect(page.getByText('下一個：00:01.00 故事的小黃花')).toBeVisible()

    await page.getByRole('button', { name: '從 00:03.50 播放' }).click()
    await setPlayback(page, 4.2)
    await tap.focus()
    await page.keyboard.press('Enter') // 一次按鍵只打一次點
    await expect(page.getByText('下一個：00:05.25 童年的盪鞦韆')).toBeVisible()

    await setPlayback(page, 6)
    await tap.click()
    await expect(page.getByText('下一個：00:08.00 從出生那年就飄著')).toBeVisible()

    // 焦點不在輸入框時，Enter 是打點快捷鍵
    await setPlayback(page, 9.5)
    await page.getByRole('region', { name: '目前歌詞' }).click()
    await page.keyboard.press('Enter')
    await expect(page.getByText('已經打到最後一句')).toBeVisible()

    await page.getByRole('button', { name: '套用歌詞' }).click()
    expect(await lyricRows(page)).toEqual([
        '[00:01.00]故事的小黃花',
        '[00:04.20][00:09.50]從出生那年就飄著',
        '[00:06.000]童年的盪鞦韆',
    ])
})

test('dragging a block moves its time; shift-click and box-select pick several', async ({ page }) => {
    await openWorkspace(page)
    // 預設縮放 100px／秒：往右拖 50px＝延後 0.5 秒
    const box = (await block(page, '3:0').boundingBox())!
    await page.mouse.move(box.x + 10, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 35, box.y + box.height / 2, { steps: 3 })
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 3 })
    await page.mouse.up()
    await expect(page.getByRole('button', { name: '從 00:01.50 播放' })).toBeVisible()
    await expect(block(page, '3:0')).toHaveClass(/bg-blue-500/)

    await block(page, '5:0').click({ modifiers: ['Shift'] })
    await expect(page.getByText('已選 2 個時間')).toBeVisible()

    // 在歌詞列上緣的空白處框選 3.6–7 秒：碰到 4:0（3.5–5.25）與 5:0（5.25–8），不碰 3:0（1.5–3.5）
    const lane = (await page.getByRole('group', { name: '時間軸' }).boundingBox())!
    const y = lane.y + 20 + 96 + 3
    await page.mouse.move(lane.x + 360, y)
    await page.mouse.down()
    await page.mouse.move(lane.x + 500, y, { steps: 3 })
    await page.mouse.move(lane.x + 700, y, { steps: 3 })
    await page.mouse.up()
    await expect(page.getByText('已選 2 個時間')).toBeVisible()
    await expect(block(page, '4:0')).toHaveClass(/bg-blue-500/)
    await expect(block(page, '3:0')).not.toHaveClass(/bg-blue-500/)
})

test('arrow keys nudge the selection by the step, and undo/redo work', async ({ page }) => {
    await openWorkspace(page)
    await page.getByLabel('選取第 6 行').check()
    await page.getByLabel('步進').fill('0.05')
    await page.getByRole('region', { name: '目前歌詞' }).click()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('button', { name: '從 00:05.35 播放' })).toBeVisible()
    await page.keyboard.press('Shift+ArrowLeft')
    await expect(page.getByRole('button', { name: '從 00:04.85 播放' })).toBeVisible()

    await page.keyboard.press('ControlOrMeta+z') // 連續微調合併成一步
    await expect(page.getByRole('button', { name: '從 00:05.25 播放' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(page.getByRole('button', { name: '從 00:04.85 播放' })).toBeVisible()

    await page.getByLabel('步進').fill('3')
    await page.getByRole('region', { name: '目前歌詞' }).click()
    await page.keyboard.press('ArrowLeft') // 4.85 → 1.85
    await page.keyboard.press('ArrowLeft') // 會變成負數
    await expect(page.getByRole('button', { name: '從 00:01.85 播放' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('有時間會變成負數，未套用')
})

test('cancel discards edits after confirming; apply hands them to the tag editor', async ({ page }) => {
    const { calls } = await openWorkspace(page)
    await page.getByLabel('第 4 行歌詞').fill('故事的小黃花。')
    await page.getByRole('button', { name: '取消' }).click()
    await page.getByRole('button', { name: '繼續編輯' }).click()
    await page.keyboard.press('Escape') // Esc 不會關掉工作區
    await expect(page.getByRole('dialog', { name: '歌詞工作區：晴天' })).toBeVisible()
    await page.getByRole('button', { name: '取消' }).click()
    await page.getByRole('button', { name: '放棄修改' }).click()
    await expect(page.getByRole('dialog', { name: '歌詞工作區：晴天' })).toBeHidden()
    expect(await lyricRows(page)).toEqual(LRC.split('\n').slice(3, 6))

    await page.getByRole('button', { name: '進階編輯' }).click()
    await page.getByLabel('第 4 行歌詞').fill('故事的小黃花。')
    await page.getByRole('button', { name: '套用歌詞' }).click()
    await expect(lyricsField(page)).toHaveValue(/\[00:01\.00\]故事的小黃花。/)
    await page.getByRole('button', { name: '保存變更' }).click()
    await expect.poll(() => calls.saves.length).toBe(1)
    expect((calls.saves[0].tags as Record<string, string>[])[0].lyrics).toContain('[00:01.00]故事的小黃花。')
})

test('ctrl + wheel zooms the timeline instead of the page', async ({ page }) => {
    await openWorkspace(page)
    const zoom = page.getByLabel('縮放')
    const before = Number(await zoom.inputValue())
    const lane = (await page.getByRole('group', { name: '時間軸' }).boundingBox())!
    await page.mouse.move(lane.x + 200, lane.y + 60)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -300)
    await page.keyboard.up('Control')
    await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(before)
})

/** 拖曳時間軸上的某個點（分段移動，才會觸發拖曳門檻） */
async function dragBy(page: Page, x: number, y: number, dx: number) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y, { steps: 3 })
    await page.mouse.move(x + dx, y, { steps: 3 })
    await page.mouse.up()
}

test('dragging block edges sets start and end; ending early leaves a gap', async ({ page }) => {
    await openWorkspace(page)
    // 第一句 1.00–3.50（100px／秒）：右邊緣往左拉 100px → 2.50 結束，插入空白標記
    let box = (await block(page, '3:0').boundingBox())!
    await dragBy(page, box.x + box.width - 2, box.y + box.height / 2, -100)
    await expect(page.locator('[data-cue]')).toHaveCount(4) // 空白標記不畫成區塊
    await expect(page.getByRole('button', { name: '從 00:02.50 播放' })).toBeVisible()
    await expect(page.locator('li[data-line="4"] input[data-lyric]')).toHaveValue('')

    // 第二句（已因插入變成第 5 行）左邊緣往左拉 50px → 3.00 開始
    box = (await block(page, '5:0').boundingBox())!
    await dragBy(page, box.x + 2, box.y + box.height / 2, -50)
    await expect(page.getByRole('button', { name: '從 00:03.00 播放' })).toBeVisible()

    // 第一句右邊緣拉過下一句：空白標記移除，兩句重新接上
    box = (await block(page, '3:0').boundingBox())!
    await dragBy(page, box.x + box.width - 2, box.y + box.height / 2, 200)
    await page.getByRole('button', { name: '套用歌詞' }).click()
    expect(await lyricRows(page)).toEqual([
        '[00:01.00]故事的小黃花',
        '[00:03.00][00:08.00]從出生那年就飄著',
        '[00:05.250]童年的盪鞦韆',
    ])
})

test('double-click on empty timeline inserts a line and focuses its text', async ({ page }) => {
    await openWorkspace(page)
    const lane = (await page.getByRole('group', { name: '時間軸' }).boundingBox())!
    await page.mouse.dblclick(lane.x + 20, lane.y + 60) // 0.2 秒，第一句之前
    await page.keyboard.type('前奏')
    await expect(page.locator('li[data-line="3"] input[data-lyric]')).toHaveValue('前奏')
    await expect(page.getByRole('button', { name: '從 00:00.20 播放' })).toBeVisible()
    await expect(page.getByText('下一個：00:00.20 前奏')).toBeVisible() // 打點位置跟著行號調整後仍指向第一個

    // I：在播放頭插入；Delete：刪掉選取的那一句
    await setPlayback(page, 9)
    await page.getByRole('region', { name: '目前歌詞' }).click()
    await page.keyboard.press('i')
    await page.keyboard.type('間奏')
    await expect(page.locator('[data-cue]')).toHaveCount(6)
    await page.getByRole('region', { name: '目前歌詞' }).click()
    await page.keyboard.press('Delete')
    await expect(page.locator('[data-cue]')).toHaveCount(5)

    await page.getByRole('button', { name: '套用歌詞' }).click()
    expect((await lyricsField(page).inputValue()).split('\n').slice(3)).toEqual([
        '[00:00.20]前奏',
        '[00:01.00]故事的小黃花',
        '[00:03.50][00:08.00]從出生那年就飄著',
        '[00:05.250]童年的盪鞦韆',
        '沒有時間碼的一行',
    ])
})
