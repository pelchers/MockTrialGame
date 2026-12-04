"""Run a clone-local test driver chosen by the operator, once per selected review."""
import json
import os
from pathlib import Path
import tempfile


def collect(root, folder, job, card, required, scratch):
    from reviews import _clean, _config, _environment, _invoke, _row, DispatchError
    if folder.resolve().is_relative_to(root):
        return []
    setup = _config(folder,'checks.json')
    if not setup:
        return []
    names = setup.get('checks')
    if not isinstance(names,list) or not all(isinstance(n,str) for n in names):
        raise ValueError('checks.json requires a list of metric names.')
    names = [name for name in required if name in names]
    if not names:
        return []

    def unavailable(reason):
        return [_row(n,required[n],'blocked',actual=reason) for n in names]

    # Paths in the card, web request or model response cannot select a process.
    command = setup.get('command')
    if not isinstance(command,list) or not 1 <= len(command) <= 12 or not all(isinstance(x,str) for x in command):
        return unavailable('Configure the fixed local test driver command.')
    executable = Path(command[0])
    if not executable.is_absolute() or not executable.is_file() or executable.resolve().is_relative_to(root):
        return unavailable('Install the driver outside the checkout.')
    if executable.stem.casefold() in {'cmd','powershell','pwsh','sh','bash','wscript','cscript'}:
        return unavailable('Configure a test driver executable or a Python or Node script.')
    if executable.stem.casefold().startswith(('python','node')):
        script = Path(command[1]) if len(command)>1 else None
        if not script or not script.is_absolute() or not script.is_file() or script.resolve().is_relative_to(root):
            return unavailable('The trusted driver script must be an absolute file outside the checkout.')
    limit = setup.get('timeout',180)
    if type(limit) is not int or not 1 <= limit <= 1800:
        return unavailable('Configure a timeout from 1 to 1800 seconds.')
    lock = Path(os.environ.get('CDP_E2E_LOCK') or Path(tempfile.gettempdir())/'cdp-e2e.lock')
    queue = lock.with_name(lock.name+'.queue')
    if not lock.is_absolute() or lock.resolve().is_relative_to(root):
        return unavailable('Choose an absolute shared lock outside the checkout.')
    if queue.is_dir() and next(queue.iterdir(),None):
        return unavailable('Another test run is queued for the shared environment.')
    try:
        lock.mkdir()
    except FileExistsError:
        return unavailable('Shared test environment is busy. Independent cards can proceed.')
    try:
        packet = {'version':1,'root':str(root),'snapshot':job['snapshot'],'card':card['id'],
                  'profile':job['profile'],'scopes':card.get('scopes',[]),'checks':names}
        code, out, _ = _invoke(command,json.dumps(packet).encode(),scratch,_environment(),limit)
        if code:
            return unavailable(f'Local test driver exited {code} without a complete report.')
        report = json.loads(out)
        if not isinstance(report,dict) or report.get('snapshot')!=job['snapshot'] or not isinstance(report.get('checks'),dict):
            return unavailable('The local report did not identify the requested snapshot.')
        rows = []
        for name in names:
            reading = report['checks'].get(name)
            row = _row(name,required[name])
            if isinstance(reading,dict):
                status = reading.get('status')
                evidence = _clean(reading.get('evidence'),800)
                actual = _clean(reading.get('actual'),1200)
                if status in ('passed','failed','not_applicable','blocked') and evidence and actual:
                    row = _row(name,required[name],status,evidence,actual)
            rows.append(row)
        return rows
    except (DispatchError,OSError,ValueError):
        return unavailable('The local test driver timed out or returned unreadable measurements.')
    finally:
        lock.rmdir()
