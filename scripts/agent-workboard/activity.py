"""Read Codex thread identity and lifecycle markers without retaining chat content."""
import json
import os
from pathlib import Path
import sqlite3
import time

from store import git

def recent_threads(root):
    home=Path(os.environ.get('CODEX_HOME') or Path.home()/'.codex')
    indexes=sorted(home.glob('state_*.sqlite'), key=lambda p:p.stat().st_mtime,reverse=True)
    if not indexes:
        return []
    entries=git(root,'worktree','list','--porcelain','-z').split(b'\0')
    roots={Path(os.fsdecode(line[9:])).resolve() for line in entries if line.startswith(b'worktree ')}
    now=time.time()
    with sqlite3.connect(indexes[0].as_uri()+'?mode=ro',uri=True,timeout=.3) as db:
        rows=list(db.execute("""SELECT id,cwd,source,agent_nickname,agent_role,model,rollout_path,updated_at
            FROM threads WHERE archived=0 AND updated_at>=? ORDER BY updated_at DESC""",(now-86400,)))
    sessions=[]
    for key,cwd,source,nick,role,model,rollout,updated in rows:
        checkout=Path(cwd.removeprefix('\\\\?\\')).resolve()
        if not any(checkout.is_relative_to(path) for path in roots):
            continue
        # A separately initialized nested repository owns its own terminals.
        if checkout not in roots:
            owner=next((p for p in (checkout,*checkout.parents) if (p/'.git').exists()),None)
            if owner not in roots:
                continue
        meta=json.loads(source) if source.startswith('{') else {}
        child=meta.get('subagent',{})
        spawn=child.get('thread_spawn',{}) if isinstance(child,dict) else {}
        parent=spawn.get('parent_thread_id','')
        stamp=updated
        state='recent activity'
        path=Path(rollout)
        if path.is_file() and path.resolve().is_relative_to((home/'sessions').resolve()):
            stamp=max(stamp,path.stat().st_mtime)
            with path.open('rb') as f:
                f.seek(max(0,path.stat().st_size-65536))
                lines=f.read(65536).splitlines()
            for line in reversed(lines):
                if b'"type":"event_msg"' not in line:
                    continue
                try:
                    e=json.loads(line)['payload']['type']
                except (ValueError,KeyError):
                    continue
                if e in ('task_complete','turn_aborted','shutdown_complete'):
                    state='ended' if parent else 'idle'
                    break
                if e in ('task_started','exec_command_begin','agent_message','user_message'):
                    break
        if state=='recent activity' and now-stamp>300:
            state='quiet'
        sessions.append(dict(id='codex:'+key,provider='codex',model=model or '',worktree=str(checkout),
                             state=state,seen=stamp,parent='codex:'+parent if parent else '',
                             role=nick or role or ('Subagent' if parent else 'Primary agent'),source='Local thread activity'))
    return sessions
