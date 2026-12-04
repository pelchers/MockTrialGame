"""Durable attribution and card-specific ADR drafts."""
import json
import os
from pathlib import Path
import re
import tempfile
from datetime import date, datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS people(name TEXT PRIMARY KEY COLLATE NOCASE,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS card_requests(request_id TEXT PRIMARY KEY, digest TEXT NOT NULL, card TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS archive_choices(card TEXT PRIMARY KEY,archived INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS card_info(id TEXT PRIMARY KEY, author_name TEXT,author_kind TEXT,
    human TEXT,source_human TEXT,done TEXT,done_basis TEXT,source_date TEXT,
    adr_state TEXT DEFAULT '', planner TEXT DEFAULT '', plan_state TEXT DEFAULT '', plan_note TEXT DEFAULT '');
"""

def directory(db):
    return [dict(row) for row in db.execute('SELECT name,active FROM people ORDER BY name COLLATE NOCASE')]

def review_evidence(record):
    """Project old host-formatted criterion citations without editing the saved review."""
    metrics = []
    affected = 0
    for metric in record.get('metrics') or []:
        if (isinstance(metric, dict) and metric.get('status') in ('passed', 'failed')
                and isinstance(metric.get('evidence'), str)
                and re.match(r'^Card criteria:[1-9][0-9]* — ', metric['evidence'])):
            metric = {**metric, 'recorded_status': metric['status'], 'recorded_evidence': metric['evidence'],
                      'recorded_actual': metric.get('actual', ''), 'status': 'not_run', 'evidence': '',
                      'actual': 'Only the card criterion was cited.'}
            affected += 1
        metrics.append(metric)
    if not affected:
        return record
    state = record['state']
    if state in ('passed', 'changes_requested'):
        statuses = {metric.get('status') for metric in metrics if isinstance(metric, dict)}
        state = ('changes_requested' if 'failed' in statuses else
                 'blocked' if 'blocked' in statuses else 'incomplete')
    count = '1 metric cited' if affected == 1 else f'{affected} metrics cited'
    return {**record, 'state': state, 'recorded_state': record['state'], 'metrics': metrics,
            'recorded_summary': record.get('summary', ''),
            'summary': f'{count} only the card criteria. Those metrics need supporting evidence.'}

def person_name(name):
    if not isinstance(name,str) or not 1<=len(name.strip())<=100 or not name.isprintable():
        raise ValueError('Enter a display name of 1 to 100 printable characters.')
    return name.strip()

def change_person(db,data):
    name = person_name(data.get('name'))
    previous = data.get('previous')
    if previous:
        old=db.execute('SELECT name FROM people WHERE name=?',(previous,)).fetchone()
        if not old:
            raise ValueError('Unknown directory entry.')
        if db.execute('SELECT 1 FROM people WHERE name=? AND name<>? COLLATE NOCASE',(name,previous)).fetchone():
            raise ValueError('That name is already in the directory.')
        db.execute('UPDATE people SET name=?,active=? WHERE name=?',(name,int(bool(data.get('active',True))),previous))
        db.execute("UPDATE meta SET value=? WHERE key='default_human' AND value=? COLLATE NOCASE",
                   (name if data.get('active',True) else '',previous))
        for column in ('human','source_human','author_name'):
            condition = " AND author_kind='Human'" if column=='author_name' else ''
            db.execute(f'UPDATE card_info SET {column}=? WHERE {column}=? COLLATE NOCASE'+condition,(name,previous))
    else:
        if db.execute('SELECT 1 FROM people WHERE name=?',(name,)).fetchone():
            raise ValueError('That person already exists. Use Edit to rename or deactivate them.')
        db.execute('INSERT INTO people(name) VALUES(?)',(name,))

def assign(db,key,data):
    human = data.get('responsible','')
    if human and not db.execute('SELECT 1 FROM people WHERE name=? AND active=1',(human,)).fetchone():
        existing=db.execute('SELECT COALESCE(human,source_human) FROM card_info WHERE id=?',(key,)).fetchone()
        if not existing or existing[0]!=human:
            raise ValueError('Choose an active human owner from Board settings.')
    kind=data.get('author_kind','Unknown')
    if kind not in ('Human','Agent','Unknown'):
        raise ValueError('Choose Human, Agent or Unknown for the author.')
    author=person_name(data.get('author') or 'Unknown')
    db.execute('INSERT OR IGNORE INTO card_info(id) VALUES(?)',(key,))
    db.execute('UPDATE card_info SET author_name=?,author_kind=?,human=? WHERE id=?',(author,kind,human,key))

def enrich(db,card,info):
    if info:
        card['author']=info['author_name'] or card['author']
    author=card['author'] or 'Unknown'
    inferred='Agent' if re.match(r'^(OpenAI Codex|Anthropic Claude|codex|claude)\b',author,re.I) else 'Human' if author=='local user' else 'Unknown'
    card['author_kind']=(info['author_kind'] if info else '') or inferred
    card['responsible']=((info['human'] if info['human'] is not None else info['source_human']) if info else '') or ''
    card['completed_at']=(info['done'] or info['source_date']) if info and card['stage']=='Passed' else None
    card['completion_basis']=(info['done_basis'] if info else '') or ('ADR record' if card['stage']=='Passed' else '')
    for field in ('adr_state','planner','plan_state','plan_note'):
        card[field]=(info[field] if info else '') or ''
    return card

def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')

def completion_stamp(input_date):
    if not input_date:
        return timestamp()
    if not isinstance(input_date,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',input_date):
        raise ValueError('Use a calendar date for completion.')
    day=date.fromisoformat(input_date)
    if day>date.today():
        raise ValueError('A completion date cannot be in the future.')
    return day.isoformat()

def adr_path(key,planned=False):
    if not re.fullmatch(r'task-[0-9a-f]{12}',key):
        raise ValueError('ADR drafts belong to manually created cards.')
    return f'.adr/workboard/{key}'+('.plan.md' if planned else '.md')

def scaffold(card):
    parts=['# '+card['title'],'Status: draft',f"Card: {card['id']}",'Author: '+card['author'],
           'Responsible owner: '+(card['responsible'] or 'Unassigned'),'## Objective',
           card['description'] or card['title'],'## Editable paths']
    parts.extend('- '+path for path in card['scopes'])
    parts.append('## Acceptance criteria')
    parts.extend('- [ ] '+str(item) for item in card['criteria'])
    parts.append('## Source conversation')
    parts.extend('- '+ref['path']+':'+str(ref.get('line',1)) for ref in card['refs'] if ref['kind']=='chat')
    parts.extend(['## Decisions and alternatives','## Validation and evidence'])
    return '\n\n'.join(parts)+'\n'

def publish(root,key,body,planned=False):
    path=root/adr_path(key,planned)
    if path.resolve()!=path or not path.resolve().is_relative_to(root):
        raise ValueError('ADR destination was redirected.')
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as temp:
        scratch=Path(temp.name)
        try:
            temp.write(body.encode('utf-8'))
        except BaseException:
            temp.close()
            scratch.unlink(missing_ok=True)
            raise
    try:
        try:
            os.link(scratch,path)
        except FileExistsError:
            if not path.is_file() or not path.read_text(encoding='utf-8').startswith(body.splitlines()[0]+'\n'):
                raise ValueError('An existing ADR at this path needs inspection.')
    finally:
        scratch.unlink(missing_ok=True)
    return path
