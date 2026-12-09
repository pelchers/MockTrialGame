"""Read the host's current hook inventory. No session or model turn is created."""
from collections import Counter
import json
import subprocess
from threading import Timer
from reviews import _command

def inspect(root):
    argv=_command('codex',root)
    if not argv:
        raise ValueError('Codex CLI was not found.')
    with subprocess.Popen([*argv,'app-server','--stdio'],cwd=root,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL,encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)) as proc:
        timer=Timer(8,proc.kill)
        timer.start()
        def send(message):
            proc.stdin.write(json.dumps(message)+'\n')
            proc.stdin.flush()
        def call(index,method,params):
            send({'id':index,'method':method,'params':params})
            for line in proc.stdout:
                result=json.loads(line)
                if result.get('id')==index:
                    if 'error' in result:
                        raise ValueError('Installed Codex does not support this hook inventory request.')
                    return result['result']
            raise ValueError('Codex hook inventory closed or timed out.')
        try:
            call(1,'initialize',{'clientInfo':{'name':'workboard_inventory','version':'1'},'capabilities':{'experimentalApi':True}})
            send({'method':'initialized'})
            report=call(2,'hooks/list',{'cwds':[str(root)]})
        finally:
            timer.cancel()
            proc.kill()
    groups=Counter()
    errors=[]
    for entry in report.get('data',[]):
        errors.extend(str(e.get('message','Definition error'))[:200] for e in entry.get('errors',[]))
        for hook in entry.get('hooks',[]):
            source=hook.get('pluginId') or hook.get('sourcePath') or 'Host'
            state=hook.get('trustStatus','unknown') if hook.get('enabled',True) else 'disabled'
            groups[source,state]+=1
    return {'checkout':str(root),
            'groups':[{'source':src,'state':state,'count':n} for (src,state),n in sorted(groups.items())],
            'errors':errors}
