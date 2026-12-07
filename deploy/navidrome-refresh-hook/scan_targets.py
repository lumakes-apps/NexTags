"""Translate NexTags /Music folders to Navidrome libraryID:relativeFolder targets."""
import json
from pathlib import Path, PurePosixPath
import sqlite3
import sys


def scan_targets(request: dict, libraries: list) -> list:
    # 舊事件沒有明確路徑時，維持原有全庫快速掃描。
    if request.get('scan_all', True):
        return []
    if not request.get('folders'):
        raise ValueError('定向掃描缺少資料夾')
    targets = set()
    for folder in request['folders']:
        path = PurePosixPath(folder)
        if '..' in path.parts or '\n' in folder or '\r' in folder:
            raise ValueError('無效的掃描資料夾')
        matches = []
        for library_id, name in libraries:
            root = PurePosixPath('/Music') / name
            if path.is_relative_to(root):
                matches.append(f'{library_id}:{path.relative_to(root).as_posix()}')
        if len(matches) != 1:
            raise ValueError(f'資料夾無法唯一對應 Navidrome 音樂庫：{folder}')
        targets.update(matches)
    return sorted(targets)


if __name__ == '__main__':
    request = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    with sqlite3.connect(Path(sys.argv[2]).resolve().as_uri() + '?mode=ro', uri=True) as db:
        targets = scan_targets(request, db.execute('SELECT id,name FROM library').fetchall())
    for target in targets:
        print(target)
