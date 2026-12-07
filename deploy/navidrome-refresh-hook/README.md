# Navidrome refresh hook

Navidrome 插件啟用且開啟 refresh hook 時，NexTags 在儲存標籤、匯入、封面更新、產生 M3U、以及排程檔案移動時，會把請求寫到
`/app/data/navidrome_refresh/request.json`（docker volume `nextags_app-data`）。
主機上的 systemd 監看這個資料夾。標籤與封面儲存會將所有尚未完成的資料夾合併，
從 Navidrome SQLite 的 `library` 表查出 library ID，再執行指定資料夾的強制重掃，不重啟 Navidrome。
音樂庫名稱須對應 NexTags `/Music` 下的頂層資料夾（與既有最愛同步契約相同）。
無法對應音樂庫時回報失敗，不自動擴大成全庫掃描。
沒有明確資料夾的舊事件仍沿用重建容器與全庫快速掃描。

主機需有 Python 3；`scan_targets.py` 必須和 hook 腳本一起安裝。
每一輪只確認該輪請求快照；掃描中抵達的新請求會在下一輪處理，不因同秒更新而漏掉。

掃描結束後腳本會寫入 `/app/data/navidrome_status/status.json`：

```json
{"ok": true, "request_requested_at": "<這次掃描涵蓋的請求時間>", "completed_at": "<完成時間>"}
```

NexTags 的「編輯後移動檔案」依此判斷：涵蓋標籤寫入的掃描已完成，才實際搬移檔案，
讓 Navidrome 先記下新標籤，搬移時才認得出同一首歌、保留播放紀錄。
狀態檔必須放在 `navidrome_refresh/` 以外，否則寫入會再次觸發 `.path` unit，造成無限掃描。

## 安裝位置

| 檔案 | 主機路徑 |
|---|---|
| `nextags-navidrome-refresh-hook.sh` | `/usr/local/sbin/`（可執行） |
| `scan_targets.py` | `/usr/local/sbin/` |
| `nextags-navidrome-refresh-hook.path` | `/etc/systemd/system/` |
| `nextags-navidrome-refresh-hook.service` | `/etc/systemd/system/` |

```bash
install -m 755 nextags-navidrome-refresh-hook.sh /usr/local/sbin/
install -m 644 scan_targets.py /usr/local/sbin/
install -m 644 nextags-navidrome-refresh-hook.path nextags-navidrome-refresh-hook.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nextags-navidrome-refresh-hook.path
```

紀錄寫在 `/var/log/nextags-navidrome-refresh-hook.log`。
