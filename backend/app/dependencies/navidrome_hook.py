import fcntl
import json
import os
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Dict, Optional

from app.dependencies.logger import logger


REQUEST_FILE = os.getenv(
    "NAVIDROME_HOOK_REQUEST_FILE",
    "/app/data/navidrome_refresh/request.json",
)
STATUS_FILE = os.getenv('NAVIDROME_HOOK_STATUS_FILE', '/app/data/navidrome_status/status.json')


def _read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}


def _covered(request: dict, status: dict) -> bool:
    if not status.get('ok'):
        return False
    try:
        return datetime.fromisoformat(status['request_requested_at']) >= datetime.fromisoformat(request['requested_at'])
    except (KeyError, TypeError, ValueError):
        return False


def request_navidrome_refresh(
    reason: str,
    payload: Optional[Dict[str, Any]] = None,
) -> None:
    """Signal the host-level Navidrome refresh hook without blocking the app flow."""
    try:
        request_file = Path(REQUEST_FILE)
        request_file.parent.mkdir(parents=True, exist_ok=True)
        folders = set()
        scan_all = reason not in {'tags_saved', 'audio_cover_update'}
        if not scan_all:
            path = PurePosixPath((payload or {}).get('file_path', ''))
            if not path.is_relative_to('/Music') or '..' in path.parts or path == PurePosixPath('/Music'):
                raise ValueError('掃描檔案必須位於 /Music 內')
            folders.add(str(path.parent))

        # 鎖放在監看目錄外，避免單純取得鎖也觸發 systemd .path。
        lock_file = request_file.parent.with_suffix('.lock')
        with lock_file.open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            previous = _read_json(request_file)
            if previous and not _covered(previous, _read_json(Path(STATUS_FILE))):
                folders.update(previous.get('folders', []))
                scan_all = scan_all or previous.get('scan_all', True)
            request_payload = {
                'reason': reason,
                'payload': payload or {},
                'requested_at': datetime.now(timezone.utc).isoformat(),
                'folders': sorted(folders),
                'scan_all': scan_all,
            }
            tmp_file = request_file.with_suffix('.tmp')
            tmp_file.write_text(json.dumps(request_payload, ensure_ascii=False), encoding='utf-8')
            os.replace(tmp_file, request_file)
        logger.info(f"已送出 Navidrome refresh hook: {reason}")
    except Exception as exc:
        logger.warning(f"送出 Navidrome refresh hook 失敗: {exc}")
