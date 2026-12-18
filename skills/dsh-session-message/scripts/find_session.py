#!/usr/bin/env python3
"""按 Hang 提到的话找 DSH 普通会话的 sessionId。

使用：
  python3 find_session.py 豆瓣 酷安
  python3 find_session.py --limit 20 安装 最新
  python3 find_session.py                 # 最近会话
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path


def dsh_home() -> Path:
    return Path(os.environ.get("DSH_HOME", str(Path.home() / ".dsh"))).expanduser()


def load_json(path: Path):
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def cached_metadata(home: Path, sid: str) -> dict:
    doc = load_json(home / "storages" / "session_projcache" / "sessions" / (sid + ".json"))
    if not isinstance(doc, dict):
        return {}
    record = doc.get('record')
    if not isinstance(record, dict):
        return {}
    rows = record.get('rows') or {}
    if not isinstance(rows, dict):
        rows = {}
    snap = rows.get('titleSnapshot') or {}
    val = snap.get('val') if isinstance(snap, dict) else None
    title = val.get('title') if isinstance(val, dict) else None
    if not isinstance(title, str) or not title.strip():
        raw = rows.get('title') or {}
        value = raw.get('val') if isinstance(raw, dict) else None
        title = value if isinstance(value, str) else None
    identity = record.get('identity') or {}
    cwd = identity.get('cwd') if isinstance(identity, dict) else None
    if not isinstance(cwd, str):
        raw = rows.get('workingDirectory') or {}
        cwd = raw.get('val') if isinstance(raw, dict) else None
    objective = None
    goal = (rows.get('goal') or {}).get('val')
    if isinstance(goal, dict):
        current = goal.get('current') or {}
        if isinstance(current, dict):
            inner = current.get('goal') or {}
            if isinstance(inner, dict):
                objective = inner.get('objective')
    first = None
    ti = (rows.get('titleInput') or {}).get('val')
    if isinstance(ti, dict):
        f = ti.get('first') or {}
        if isinstance(f, dict):
            first = f.get('text')
    return {
        'title': title if isinstance(title, str) else '',
        'cwd': cwd if isinstance(cwd, str) else '',
        'objective': objective if isinstance(objective, str) else '',
        'first': first if isinstance(first, str) else '',
    }


def title_from_log(path: Path) -> str:
    title = ''
    compressed = path.suffix.lower() in ('.zst', '.zstd')
    if compressed:
        try:
            proc = subprocess.Popen(['zstd', '-dc', str(path)], stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, text=True, errors='replace')
        except OSError:
            return ''
        stream = proc.stdout
    else:
        try:
            stream = path.open('r', encoding='utf-8', errors='replace')
        except OSError:
            return ''
    try:
        for line in stream:
            if 'session/title' not in line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if obj.get('type') != 'session/title':
                continue
            data = obj.get('data') or {}
            value = data.get('title') if isinstance(data, dict) else None
            if isinstance(value, str):
                title = value
    finally:
        if compressed:
            stream.close()
            proc.wait()
        else:
            stream.close()
    return title


def session_logs(sessions: Path) -> dict:
    logs = {}
    if not sessions.is_dir():
        return logs
    for path in sessions.glob('*/*/session.v*.jsonl*'):
        if not path.is_file():
            continue
        sid = path.parent.name
        if not sid.startswith('session-'):
            continue
        try:
            mtime = path.stat().st_mtime
        except OSError:
            continue
        if sid not in logs or mtime > logs[sid][1]:
            logs[sid] = (path, mtime)
    return logs


def archived_ids(home: Path) -> set:
    data = load_json(home / 'storages' / 'workspace.json') or {}
    global_state = data.get('global') if isinstance(data, dict) else None
    values = global_state.get('archivedSessionIds') if isinstance(global_state, dict) else None
    return set(x for x in values if isinstance(x, str)) if isinstance(values, list) else set()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('terms', nargs='*', help='标题/目标/首条提问里的关键词；只管给关键词，不要给整句')
    parser.add_argument('--limit', type=int, default=10, help='最多显示多少条（默认 10）')
    args = parser.parse_args()
    if args.limit < 1:
        parser.error('--limit must be >= 1')
    home = dsh_home()
    logs = session_logs(home / 'sessions')
    if not logs:
        print('没有找到 DSH 会话文件：' + str(home / 'sessions'), file=sys.stderr)
        return 1
    tokens = [word.casefold() for term in args.terms for word in term.split() if word]
    archived = archived_ids(home)
    rows = []
    for sid, (path, mtime) in logs.items():
        meta = cached_metadata(home, sid)
        title = meta.get('title', '')
        if not title and sid not in archived:
            title = title_from_log(path)
        row = {
            'id': sid, 'title': title, 'mtime': mtime, 'path': path,
            'cwd': meta.get('cwd', ''),
        }
        hay = '\n'.join([sid, title, row['cwd'], meta.get('objective', ''), meta.get('first', '')]).casefold()
        if tokens and not all(token in hay for token in tokens):
            continue
        row['title_match'] = bool(tokens) and all(token in title.casefold() for token in tokens)
        row['meta'] = meta
        rows.append(row)
    rows.sort(key=lambda r: (r['title_match'], r['mtime']), reverse=True)
    if not rows:
        print('没有同时包含这些关键词的会话。去掉关键词可以列最近会话。', file=sys.stderr)
        return 1
    print('# sessionId | 标题 | 最近更新 | 工作目录')
    for row in rows[:args.limit]:
        stamp = datetime.fromtimestamp(row['mtime']).strftime('%Y-%m-%d %H:%M')
        flag = ' [已归档]' if row['id'] in archived else ''
        title = row['title'] or '(无标题缓存)'
        print(f"{row['id']} | {title}{flag} | {stamp} | {row['cwd']}")
        if tokens and not row['title_match']:
            hint = row['meta'].get('first') or row['meta'].get('objective') or ''
            if hint:
                print('  线索: ' + hint.replace('\n', ' ')[:180])
    if len(rows) > args.limit:
        print(f'# 还有 {len(rows) - args.limit} 条未显示，可用 --limit 查看')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
