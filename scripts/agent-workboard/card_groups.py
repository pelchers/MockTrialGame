"""Persistent presentation overlays for ADR cards. change() uses the caller's write transaction."""
from collections import defaultdict
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time
import uuid

from adr_identity import checklist_text, standalone_blocks


TASK = re.compile(r'task-[0-9a-f]{12}')
SLUG = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_.@-]*')


def schema(db):
    for statement in (
        """CREATE TABLE IF NOT EXISTS scope_groups(
           seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
           operation TEXT NOT NULL, session TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS scope_members(
           group_id TEXT, member TEXT, PRIMARY KEY(group_id,member))""",
        'CREATE TABLE IF NOT EXISTS scope_links(card TEXT PRIMARY KEY, phase TEXT NOT NULL)',
        """CREATE TABLE IF NOT EXISTS scope_appends(
           card TEXT PRIMARY KEY, session TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS scope_requests(
           request_id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL)""",
    ):
        db.execute(statement)


def _conflict(message):
    from store import Conflict
    raise Conflict(message)


def _scope(card):
    value = card.get('adr_scope') or {}
    return json.loads(value) if isinstance(value, str) else dict(value)


def _sort_phase(value):
    return [int(part) if i % 2 else part.casefold()
            for i, part in enumerate(re.split(r'(\d+)', value))]


def _session(scope):
    slug = scope['session']
    return dict(session=slug, session_name=scope.get('session_name') or slug,
                session_number=scope.get('session_number'), phases=[], items=[])


def _prefix(session):
    return f"S{session['session_number']}" if session.get('session_number') else session['session']


def _index(db):
    """Resolve source identity, explicit links and portable tasks once for one board snapshot."""
    rows = [dict(r) for r in db.execute("""SELECT id,title,stage,archived,adr_scope FROM cards
            WHERE adr_scope <> '{}' OR id LIKE 'task-%'""")]
    links = dict(db.execute('SELECT card,phase FROM scope_links'))
    appends = {r['card']: r for r in db.execute('SELECT * FROM scope_appends')}
    sessions, phases, identities = {}, {}, {}
    for row in rows:
        key = row['id']
        scope = identities[key] = _scope(row)
        slug = scope.get('session')
        if not slug:
            continue
        sessions.setdefault(slug, _session(scope))
        phase = scope.get('phase')
        if (phase and scope.get('kind') == 'phase' and scope.get('phase_kind') == 'phase'
                and key == f'adr:{slug}:phase-{str(phase).lower()}'):
            phases[key] = scope

    titles = {}
    for row in rows:
        key = row['id']
        scope = identities[key]
        saved = appends.get(key)
        if saved:
            line = scope.get('source_line') if scope.get('source_path') == saved['path'] else None
            scope.update(kind='task', session=scope.get('session') or saved['session'],
                         source_path=saved['path'], source_line=line or saved['line'])
        if key in links:
            target = links[key]
            scope.update(kind='task', parent_id=target or None, phase=None, phase_name=None)
            scope.pop('phase_kind', None)
            if target in phases:
                parent = phases[target]
                for field in ('session','phase','session_name','session_number','phase_kind','phase_name'):
                    scope[field] = parent.get(field)
        slug = scope.get('session')
        if not slug:
            continue
        session = sessions.setdefault(slug, _session(scope))
        parent = phases.get(scope.get('parent_id'))
        title = row['title']
        if TASK.fullmatch(key) and parent:
            title = f"{_prefix(session)}P{str(parent['phase']).upper()}: {title}"
            titles[key] = title
        item = dict(id=key, title=title, stage=row['stage'], archived=bool(row['archived']),
                    kind=scope.get('kind'), phase_kind=scope.get('phase_kind'),
                    phase=scope.get('phase'), phase_name=scope.get('phase_name'))
        session['items'].append(item)
        if key in phases:
            session['phases'].append(item)
    for session in sessions.values():
        session['phases'].sort(key=lambda p: _sort_phase(str(p['phase'])))
        session['items'].sort(key=lambda p: (_sort_phase(str(p['phase'] or '')), p['title'], p['id']))
    return sessions, phases, identities, titles


def catalog(db):
    sessions = _index(db)[0]
    return sorted(sessions.values(), key=lambda s: _sort_phase(s['session']))


def _views(db, sessions):
    """The newest overlay owns a tile. A whole-session rollup always describes the entire session."""
    selected = defaultdict(set)
    for group, member in db.execute('SELECT group_id,member FROM scope_members'):
        selected[group].add(member)
    groups, parents = {}, {}
    for row in db.execute("""SELECT g.*,c.title FROM scope_groups g JOIN cards c ON c.id=g.id ORDER BY seq DESC"""):
        group = row['id']
        session = sessions.get(row['session'], {})
        whole = row['operation'] == 'session'
        if whole:
            members = session.get('items', [])
        else:
            members = [p for p in session.get('phases', []) if p['id'] in selected[group] and p['id'] not in parents]
        ids = [p['id'] for p in members]
        visible = [i for i in ids if i not in parents]
        parents.update(dict.fromkeys(visible, group))
        stages = {p['stage'] for p in members}
        groups[group] = (dict(operation=row['operation'], session=row['session'], title=row['title'],
                              members=ids, count=len(ids), hidden=not visible),
                         next(iter(stages)) if len(stages) == 1 else 'Working' if ids else 'Ready',
                         bool(ids) and all(p['archived'] for p in members))
    return groups, parents


def decorate_many(db, cards):
    sessions, phases, identities, titles = _index(db)
    groups, parents = _views(db, sessions)
    for card in cards:
        key = card['id']
        scope = card['adr_scope'] = identities[key] if key in identities else _scope(card)
        card['group_id'] = parents.get(key, '')
        card['group'] = None
        if key in groups:
            group, card['stage'], card['archived'] = groups[key]
            card['group'] = group
            session = sessions.get(group['session'], dict(session=group['session']))
            scope.update(kind='group', session=group['session'], session_name=session.get('session_name'),
                         session_number=session.get('session_number'))
            prefix = _prefix(session)
            if group['operation'] == 'bundle':
                prefix += '+'.join('P' + str(phases[m]['phase']).upper() for m in group['members'])
            card['title'] = prefix + ': ' + group['title']
        elif key in titles:
            card.setdefault('raw_title', card['title'])
            card['title'] = titles[key]
        if 'refs' in card and scope.get('source_path') and scope.get('source_line'):
            path, line = scope['source_path'], scope['source_line']
            if not any(r.get('path') == path and r.get('line') == line for r in card['refs']):
                card['refs'].append(dict(kind='plan', label='ADR task entry', path=path, line=line))
    return cards


def decorate(db, card):
    decorate_many(db, [card])
    return card


@contextmanager
def _publish_lock(folder):
    """Serialize publication across registries and sessions without writing a repo lock file."""
    if os.name != 'nt':
        import fcntl
        fd = os.open(folder, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)
        return
    # Windows cannot flock a directory. A named mutex is released even if a publisher dies.
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.ReleaseMutex.argtypes = kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    key = hashlib.sha256(os.fsencode(os.path.normcase(str(folder)))).hexdigest()
    mutex = kernel.CreateMutexW(None, False, 'Local\\AgentWorkboardAppend-' + key)
    if not mutex:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        waited = kernel.WaitForSingleObject(mutex, 5000)
        if waited == 258:  # WAIT_TIMEOUT
            _conflict('Another writer is publishing an ADR task. Retry the append.')
        if waited not in (0, 128):  # WAIT_OBJECT_0 or WAIT_ABANDONED
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            yield
        finally:
            kernel.ReleaseMutex(mutex)
    finally:
        kernel.CloseHandle(mutex)


def _marker_line(content, key, expected, recorded=False):
    try:
        _, records = standalone_blocks(content.decode('utf-8-sig').splitlines())
    except UnicodeDecodeError as error:
        raise ValueError('The primary task list must be UTF-8.') from error
    matches = [(line, data) for task, line, data in records if task == key]
    if len(matches) != 1:
        _conflict('The task block must be uniquely readable by the ADR scanner.')
    line, payload = matches[0]
    # Relinking an already-published task is a board overlay; its original phase stays in the file.
    compare = ('title', 'scopes', 'criteria') if recorded else expected.keys()
    if any(payload.get(field) != expected[field] for field in compare):
        _conflict('The same ADR task ID already records different task data.')
    return line


def _append(root, row, slug, parent, recorded):
    key = row['id']
    path = Path('.adr', 'orchestration', slug, 'primary_task_list.md')
    # The board DB is shared by linked worktrees; the owning card chooses the destination checkout.
    checkout = Path(row['checkout'] or root).resolve(strict=True)
    if checkout != Path(root).resolve(strict=True):
        from store import repository
        actual, common = repository(checkout)
        if actual != checkout or common != repository(root)[1]:
            raise ValueError('The card belongs to a different repository.')
    target = checkout / path
    if target.resolve() != target or not target.is_file():
        raise ValueError('The session needs an existing, unredirected primary task list.')
    with _publish_lock(target.parent.parent):
        marker = f'<!-- workboard:standalone:start {key} -->'.encode()
        for other in target.parent.parent.glob('*/primary_task_list.md'):
            if other != target and other.resolve() == other and other.is_file() and other.stat().st_nlink == 1:
                if marker in other.read_bytes().removeprefix(b'\xef\xbb\xbf').splitlines():
                    _conflict('This task ID already has an ADR source in another session.')
        line = _publish_task(target, row, parent, recorded)
        return path.as_posix(), line


def _publish_task(target, row, parent, recorded):
    key = row['id']
    meta = dict(title=row['title'], criteria=json.loads(row['criteria']), scopes=json.loads(row['scopes']),
                parent_id=parent or None)
    if not all(isinstance(t, str) for t in [meta['title'], *meta['criteria'], *meta['scopes']]):
        raise ValueError('ADR titles, criteria and scopes must be text.')
    encoded = json.dumps(meta, ensure_ascii=True, separators=(',', ':')).replace('<', r'\u003c').replace(
        '>', r'\u003e').replace('--', r'\u002d\u002d')
    start = f'<!-- workboard:standalone:start {key} -->'.encode()
    end = f'<!-- workboard:standalone:end {key} -->'.encode()
    display = [f'- [ ] {checklist_text(meta["title"])}', *['  - [ ] '+checklist_text(c) for c in meta['criteria']]]
    body = [start, f'<!-- workboard:card {encoded} -->'.encode(), b'',
            *(s.encode('utf-8') for s in display), end]
    flags = os.O_RDWR | os.O_APPEND | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0)
    with os.fdopen(os.open(target, flags), 'r+b', buffering=0) as file:
        info = os.fstat(file.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or target.resolve() != target
                or not os.path.samestat(info, target.stat())):
            raise ValueError('The primary task list must be a regular, unredirected file.')
        original = file.read()
        newline = b'\r\n' if b'\r\n' in original else b'\n'
        block = newline.join(body) + newline
        lines = original.removeprefix(b'\xef\xbb\xbf').splitlines()
        if start in lines:
            index = lines.index(start)
            if lines.count(start) != 1 or lines.count(end) > 1:
                _conflict('Duplicate ADR task markers need inspection.')
            if end in lines:
                if lines.index(end) <= index:
                    _conflict('The ADR already records this task with different metadata.')
                return _marker_line(original, key, meta, recorded)
            tail = original[original.rfind(start):]
            if not block.startswith(tail):
                # An interrupted older publisher may already have written the heading-based layout.
                legacy = ['### '+checklist_text(meta['title']), '', *['- [ ] '+checklist_text(c) for c in meta['criteria']]]
                block = newline.join([*body[:3], *(s.encode('utf-8') for s in legacy), end]) + newline
                if not block.startswith(tail):
                    _conflict('The incomplete ADR task block needs inspection.')
            addition = block[len(tail):]
        else:
            if end in lines:
                _conflict('The ADR task end marker has no matching start.')
            if recorded:
                _conflict('The recorded ADR task block is missing. Check the primary task list.')
            prefix = b'' if not original else newline if original.endswith(b'\n') else newline * 2
            addition = prefix + block
        line = _marker_line(original + addition, key, meta)
        now = target.stat()
        if now.st_size != len(original) or now.st_mtime_ns != info.st_mtime_ns or not os.path.samestat(info, now):
            _conflict('The primary task list changed during append. Retry the operation.')
        # Append, never replace the operator's file. A rollback after fsync can replay the stable marker.
        remaining = memoryview(addition)
        while remaining:
            written = file.write(remaining)
            if not written:
                raise OSError('Could not finish the ADR task block.')
            remaining = remaining[written:]
        os.fsync(file.fileno())
        if not os.path.samestat(info, target.stat()):
            _conflict('The primary task list was replaced during append. Retry the operation.')
        if os.fstat(file.fileno()).st_size == len(original) + len(addition):
            return line
        file.seek(0)
        return _marker_line(file.read(), key, meta)


def change(db, root, data):
    op = data.get('operation')
    if op not in ('bundle', 'session', 'unbundle', 'phase', 'append'):
        raise ValueError('Choose a supported scope operation.')
    token = data.get('request_id')
    if token is not None and (not isinstance(token, str) or not 1 <= len(token) <= 120):
        raise ValueError('Invalid scope request ID.')
    digest = hashlib.sha256(json.dumps({k:v for k,v in data.items() if k != 'request_id'},
                                       sort_keys=True).encode()).hexdigest()
    if token:
        prior = db.execute('SELECT digest,result FROM scope_requests WHERE request_id=?', (token,)).fetchone()
        if prior:
            if prior['digest'] != digest:
                _conflict('Scope request ID already used with different inputs.')
            return json.loads(prior['result'])
    if not db.in_transaction:
        raise ValueError('Scope changes require a board transaction.')
    key = data.get('id')
    row = db.execute('SELECT * FROM cards WHERE id=?', (key,)).fetchone() if key else None
    if key and not row:
        raise KeyError('Unknown card.')
    if data.get('version') is not None and (not row or data['version'] != row['version']):
        _conflict('The card changed. Refresh it before changing its scope.')
    sessions = {s['session']: s for s in catalog(db)}
    slug = data.get('session')
    ids = data.get('ids', [])
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids) or len(set(ids)) != len(ids):
        raise ValueError('Provide a list of distinct card IDs.')
    if op != 'unbundle' and not (op == 'phase' and not ids):
        if not isinstance(slug, str) or not SLUG.fullmatch(slug) or slug not in sessions:
            raise ValueError('Choose an existing ADR session.')
    phase_ids = {p['id'] for p in sessions.get(slug, {}).get('phases', [])}
    allowed_ids = {i['id'] for i in sessions[slug]['items']} if op == 'session' else phase_ids
    if set(ids) - allowed_ids:
        raise ValueError('Choose phases from the same ADR session.')
    if op in ('bundle', 'session'):
        if op == 'bundle' and len(ids) < 2:
            raise ValueError('Choose at least two phases to bundle.')
        if not sessions[slug]['items']:
            raise ValueError('This session has no work to group.')
        title = data.get('title') or sessions[slug]['session_name']
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 300 or not title.isprintable():
            raise ValueError('Enter a printable group title of up to 300 characters.')
        key = 'group-' + uuid.uuid4().hex
        db.execute("""INSERT INTO cards(id,title,feature,stage,author,description,owner,scopes,criteria,
                      refs,manual,updated) VALUES(?,?,?,'Ready','Workboard','','','[]','[]','[]',1,?)""",
                   (key, title.strip(), slug, time.time()))
        db.execute('INSERT INTO scope_groups(id,operation,session) VALUES(?,?,?)', (key, op, slug))
        if op == 'bundle':
            db.executemany('INSERT INTO scope_members VALUES(?,?)', [(key, i) for i in ids])
        result = dict(id=key, undo=dict(operation='unbundle', id=key, version=1))
    elif op == 'unbundle':
        if not row or not db.execute('SELECT 1 FROM scope_groups WHERE id=?', (key,)).fetchone():
            raise ValueError('Choose an existing group to unbundle.')
        members = _views(db, sessions)[0][key][0]['members']
        db.execute('DELETE FROM scope_members WHERE group_id=?', (key,))
        db.execute('DELETE FROM scope_groups WHERE id=?', (key,))
        db.execute('DELETE FROM cards WHERE id=?', (key,))
        result = dict(id=key, members=members)
    else:
        if not row or not TASK.fullmatch(key):
            raise ValueError('Choose a standalone Workboard task.')
        changed = True
        if op == 'phase':
            if len(ids) > 1:
                raise ValueError('Choose a single phase.')
            parent = ids[0] if ids else ''
            current = db.execute('SELECT phase FROM scope_links WHERE card=?', (key,)).fetchone()
            changed = (current[0] if current else _scope(dict(row)).get('parent_id') or '') != parent
            if changed:
                db.execute('INSERT OR REPLACE INTO scope_links(card,phase) VALUES(?,?)', (key, parent))
            result = dict(id=key, parent_id=parent or None)
        else:
            saved = db.execute('SELECT * FROM scope_appends WHERE card=?', (key,)).fetchone()
            scope = _scope(dict(row))
            source_session = saved['session'] if saved else scope.get('session') if scope.get('source_path') else None
            if source_session and source_session != slug:
                _conflict('This standalone task already has an ADR source in another session.')
            link = db.execute('SELECT phase FROM scope_links WHERE card=?', (key,)).fetchone()
            parent = link[0] if link else scope.get('parent_id')
            if parent and parent not in phase_ids and not saved:
                raise ValueError('Append to the session of the linked phase, or detach the phase first.')
            path, line = _append(root, row, slug, parent, bool(source_session))
            changed = not saved or (saved['path'], saved['line']) != (path, line)
            if changed:
                db.execute('INSERT OR REPLACE INTO scope_appends VALUES(?,?,?,?)', (key, slug, path, line))
            result = dict(id=key, path=path, line=line)
        if changed:
            db.execute('UPDATE cards SET version=version+1,updated=? WHERE id=?', (time.time(), key))
    if token:
        db.execute('INSERT INTO scope_requests VALUES(?,?,?)', (token, digest, json.dumps(result)))
    return result
