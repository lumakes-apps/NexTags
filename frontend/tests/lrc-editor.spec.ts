import { expect, test, type Page } from '@playwright/test'
import { activeLineAt, cuesOf, parseLrc, setLineText, setLineTime, shiftLines } from '../src/lib/lrc'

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

    test('shifting touches only the selected lines and keeps their precision', () => {
        const shifted = shiftLines(LRC, [4, 5], 1500)!
        const rows = shifted.split('\n')
        expect(rows[3]).toBe('[00:01.00]故事的小黃花')
        expect(rows[4]).toBe('[00:05.00][00:09.50]從出生那年就飄著')
        expect(rows[5]).toBe('[00:06.750]童年的盪鞦韆')
        expect(rows.filter((_, i) => i !== 4 && i !== 5)).toEqual(LRC.split('\n').filter((_, i) => i !== 4 && i !== 5))
    })

    test('shifting across a minute boundary and with CRLF line endings', () => {
        expect(shiftLines('[00:59.90]a\r\n[01:00.00]b', [0], 200)).toBe('[01:00.10]a\r\n[01:00.00]b')
    })

    test('refuses a shift that would go below zero', () => {
        expect(shiftLines(LRC, [3], -1001)).toBeNull()
        expect(shiftLines(LRC, [3], -1000)!.split('\n')[3]).toBe('[00:00.00]故事的小黃花')
    })

    test('moves word-level timestamps along with the line', () => {
        expect(shiftLines('[00:01.00]<00:01.00>故事<00:01.50>的', [0], 1000)).toBe('[00:02.00]<00:02.00>故事<00:02.50>的')
    })

    test('cues walk every timestamp in time order, repeated chorus lines included', () => {
        expect(cuesOf(parseLrc(LRC)).map(c => [c.line, c.slot])).toEqual([[3, 0], [4, 0], [5, 0], [4, 1]])
    })

    test('setting one timestamp keeps the others and the original precision', () => {
        const rows = setLineTime(setLineTime(LRC, 4, 1, 9876), 5, 0, 6000).split('\n')
        expect(rows[4]).toBe('[00:03.50][00:09.87]從出生那年就飄著')
        expect(rows[5]).toBe('[00:06.000]童年的盪鞦韆')
    })

    test('replaces a line text without touching its timestamps', () => {
        expect(setLineText(LRC, 4, '從出生那年就飄著。').split('\n')[4]).toBe('[00:03.50][00:08.00]從出生那年就飄著。')
    })
})

const PATH = '/Music/B 人聲/Music/周杰倫/葉惠美/03 - 晴天.flac'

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

async function openEditor(page: Page) {
    const song = {
        Title: '晴天', Artist: '周杰倫', Album: '葉惠美', TrackNumber: '3', MainFolder: 'B 人聲', FilePath: PATH,
        Genre: [], Language: 'chi', Favorite: 'False', Cover: '', Lyrics: LRC,
    }
    const calls = { saves: [] as Record<string, unknown>[], streams: [] as string[] }
    await page.route('**/api/**', async route => {
        const url = new URL(route.request().url())
        const endpoint = url.pathname.replace('/api/', '')
        if (endpoint === 'audios/stream') {
            calls.streams.push(url.searchParams.get('path') ?? '')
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
    await page.getByRole('button', { name: '進階編輯' }).click()
    return calls
}

test('advanced mode streams the song and lists timed lines', async ({ page }) => {
    const calls = await openEditor(page)
    const list = page.getByRole('list', { name: '歌詞時間軸' })
    await expect(list.getByRole('listitem')).toHaveCount(3)
    await expect(page.getByLabel('第 5 行歌詞')).toHaveValue('從出生那年就飄著')
    await expect.poll(() => calls.streams).toContain(PATH)
})

test('clicking a timestamp seeks and highlights that line', async ({ page }) => {
    await openEditor(page)
    await page.getByRole('button', { name: '從 00:05.25 播放' }).click()
    await expect(page.locator('li[aria-current="true"]')).toHaveAttribute('data-line', '5')
    await page.getByRole('button', { name: '從 00:08.00 播放' }).click()
    await expect(page.locator('li[aria-current="true"]')).toHaveAttribute('data-line', '4')
})

test('batch shift and inline edits are saved back into the lyrics', async ({ page }) => {
    const calls = await openEditor(page)
    await page.getByLabel('全選').check()
    await page.getByLabel('位移秒數').fill('1')
    await page.getByRole('button', { name: '延後' }).click()
    await page.getByLabel('第 4 行歌詞').fill('故事的小黃花。')

    await page.getByRole('button', { name: '提前' }).click()
    await page.getByRole('button', { name: '提前' }).click()
    await page.getByRole('button', { name: '提前' }).click()
    await expect(page.getByRole('alert')).toHaveText('有時間會變成負數，未套用')

    // 切回一般編輯，看到同一份文字
    await page.getByRole('button', { name: '一般編輯' }).click()
    await expect(page.getByLabel('歌詞 (Lyrics)')).toHaveValue(/\[00:00\.00\]故事的小黃花。/)

    await page.getByRole('button', { name: '保存變更' }).click()
    await expect.poll(() => calls.saves.length).toBe(1)
    const lyrics = (calls.saves[0].tags as Record<string, string>[])[0].lyrics
    expect(lyrics).toBe([
        '[ti:晴天]', '[ar:周杰倫]', '',
        '[00:00.00]故事的小黃花。',
        '[00:02.50][00:07.00]從出生那年就飄著',
        '[00:04.250]童年的盪鞦韆',
        '沒有時間碼的一行',
    ].join('\n'))
})


const setPlayback = (page: Page, seconds: number) =>
    page.locator('audio').evaluate((a: HTMLAudioElement, t) => { a.currentTime = t }, seconds)

test('tapping stamps the current time and walks the cues in time order', async ({ page }) => {
    const calls = await openEditor(page)
    const tap = page.getByRole('button', { name: '打點', exact: true })
    await expect(page.getByText('下一個：00:01.00 故事的小黃花')).toBeVisible()

    // 點時間碼：跳過去，並把打點位置移到那裡
    await page.getByRole('button', { name: '從 00:03.50 播放' }).click()
    await expect(page.getByRole('button', { name: '從 00:03.50 播放（下一個打點位置）' })).toBeVisible()

    // 鍵盤：一次按鍵只打一次點
    await setPlayback(page, 4.2)
    await tap.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: '從 00:04.20 播放' })).toBeVisible()
    await expect(page.getByText('下一個：00:05.25 童年的盪鞦韆')).toBeVisible()

    // 滑鼠
    await setPlayback(page, 6)
    await tap.click()
    await expect(page.getByText('下一個：00:08.00 從出生那年就飄著')).toBeVisible()

    // 空白鍵打副歌的第二次出現，之後到底
    await setPlayback(page, 9.5)
    await tap.focus()
    await page.keyboard.press('Space')
    await expect(page.getByText('已經打到最後一句')).toBeVisible()
    await expect(tap).toBeDisabled()

    await page.getByRole('button', { name: '保存變更' }).click()
    await expect.poll(() => calls.saves.length).toBe(1)
    const lyrics = (calls.saves[0].tags as Record<string, string>[])[0].lyrics
    expect(lyrics.split('\n').slice(3, 6)).toEqual([
        '[00:01.00]故事的小黃花',
        '[00:04.20][00:09.50]從出生那年就飄著',
        '[00:06.000]童年的盪鞦韆',
    ])
})
