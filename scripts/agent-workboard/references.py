"""Pointers for manually created cards, derived without a model."""
import os
from pathlib import Path
import re

from store import git


def explicit_chat(root, value):
    if not value:
        return []
    match = re.fullmatch(r'(.+?)(?::(\d+))?', str(value).strip())
    path = (root / match[1]).resolve()
    if not path.is_relative_to((root/'.chat-history').resolve()) or not path.is_file() or path.suffix != '.md':
        raise ValueError('Use a Markdown path inside .chat-history, optionally followed by :line.')
    line = int(match[2] or 1)
    if line < 1:
        raise ValueError('Chat lines start at 1.')
    with path.open(encoding='utf-8-sig',errors='replace') as source:
        if not any(number == line for number,_ in enumerate(source,1)):
            raise ValueError('The selected chat line does not exist.')
    return [{'kind':'chat','path':path.relative_to(root).as_posix(),'line':line,
             'label':f'{path.name}:{line}','note':'Selected source segment.'}]


def manual_bank(root, card):
    refs = [ref for ref in card['refs'] if ref['kind']=='chat' and ref.get('note')=='Selected source segment.']
    if not refs:
        text = root/'.chat-history/user-messages.md'
        words = set(re.findall(r'[a-z0-9]{3,}',card['title'].lower())) - {'the','and','for','from','with','check','task','review'}
        scored = []
        if words and text.is_file():
            start, body = None, []
            for index,line in enumerate(text.read_text(encoding='utf-8-sig',errors='replace').splitlines()+['[end] role=user'],1):
                if re.match(r'^\[.+?\]\s+role=',line):
                    if start:
                        tokens = set(re.findall(r'[a-z0-9]{3,}',' '.join(body).lower()))
                        score = len(words & tokens)
                        if score >= min(2,len(words)):
                            scored.append((score,start))
                    start,body = index,[]
                elif start:
                    body.append(line)
        for score, line in sorted(scored,reverse=True)[:3]:
            refs.append({'kind':'chat','path':'.chat-history/user-messages.md','line':line,
                         'label':f'Conversation at line {line}','note':f'Inferred from {score} matching title terms.'})
    scopes = card['scopes']
    for path in scopes:
        refs.append({'kind':'file','label':path,'path':path,'note':'Declared work scope.'})
    if scopes:
        dirty = git(root,'--literal-pathspecs','status','--porcelain=v1','-z','--no-renames','-uall','--',*scopes)
        affected = [os.fsdecode(row[3:]) for row in dirty.split(b'\0') if len(row)>3]
        for name in affected[:30]:
            refs.append({'kind':'file','path':name,'label':name,'note':'Git reports this scoped working-tree change; author unknown.'})
        if len(affected)>30:
            refs.append({'kind':'evidence','label':f'{len(affected)-30} additional scoped working-tree changes.'})
        records = git(root,'--literal-pathspecs','log','-8','--no-renames','--format=%H%x09%s','--',*scopes,check=False)
        from ingest import _remote_evidence
        pushes = _remote_evidence(root)[1] if records else {}
        file_budget = 24
        for record in records.decode('utf8','replace').splitlines():
            sha,sep,subject = record.partition('\t')
            if not sep:
                continue
            refs.append({'kind':'commit','sha':sha,'label':f'{sha[:9]} {subject}',
                         'note':'Commit touched a declared path. Verify its relevance to this task.'})
            if file_budget:
                names = git(root,'--literal-pathspecs','show','--format=','--name-only','-z',
                            '--diff-merges=first-parent','--no-renames',sha,'--',*scopes,check=False)
                for name in [os.fsdecode(p) for p in names.split(b'\0') if p][:file_budget]:
                    refs.append({'kind':'file','sha':sha,'label':name,'path':name,'note':'Scoped path changed by this commit.'})
                    file_budget -= 1
            branches = git(root,'for-each-ref','--contains',sha,'--format=%(refname:short)','refs/remotes',check=False)
            for branch in branches.decode('utf8','replace').splitlines()[:4]:
                refs.append({'kind':'remote','sha':sha,'label':branch,'note':'Local tracking ref contains this commit; push time unknown.'})
            for selector in pushes.get(sha,())[:4]:
                refs.append({'kind':'push','sha':sha,'label':selector,'note':'This local tracking reflog explicitly records an update by push.'})
    return refs
