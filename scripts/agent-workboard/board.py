"""Local Agent Workboard service and provider hook entry point."""
import argparse
import contextlib
import hashlib
import io
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import threading
import tempfile
import time
from urllib.error import URLError
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

sys.dont_write_bytecode = True
from store import Board, Conflict, git, local_dir, repository
import steering

HERE = Path(__file__).resolve().parent
ASSETS = {'/':('index.html','text/html'),'/index.html':('index.html','text/html'),
          '/board.js':('board.js','text/javascript'),'/board.css':('board.css','text/css')}


def read_json(path, default=None):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return default


def transcript_model(path, window=262144):
    """Return the last model a Claude transcript names, or '' when none is recorded yet."""
    if not isinstance(path,str) or not path:
        return ''
    try:
        with open(path,'rb') as handle:
            handle.seek(0,os.SEEK_END)
            handle.seek(max(0,handle.tell()-window))
            tail = handle.read().decode('utf-8','replace')
    except OSError:
        return ''
    found = re.findall(r'"model"\s*:\s*"(claude-[A-Za-z0-9._-]{1,80})"',tail)
    return found[-1] if found else ''


def request(url, data=None, token=None, timeout=5):
    headers = {'Content-Type':'application/json'}
    if token:
        headers['X-Board-Token'] = token
    body = json.dumps(data).encode() if data is not None else None
    with urlopen(Request(url, data=body, headers=headers), timeout=timeout) as response:
        return json.load(response)


def live_endpoint(folder):
    record = read_json(folder/'endpoint.json', {})
    url = record.get('url','')
    if urlparse(url).hostname != '127.0.0.1':
        return None
    try:
        if request(url+'/api/health',timeout=.6).get('instance') == record.get('instance'):
            return record
    except (OSError, ValueError):
        pass
    return None


@contextlib.contextmanager
def exclusive(folder):
    handle = (folder/'service.lock').open('a+b')
    try:
        handle.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle,fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        yield False
        return
    try:
        yield True
    finally:
        handle.close()


def write_record(path, data):
    temp = path.with_suffix('.new')
    temp.write_text(json.dumps(data), encoding='utf-8')
    temp.replace(path)


class WorkServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False


class Service:
    def __init__(self, root, folder):
        import reviews
        self.adapters = reviews
        self.board = Board(root, folder)
        self.root = root
        self.common = repository(root)[1]
        self.folder = folder
        self.instance = secrets.token_hex(16)
        self.token = secrets.token_urlsafe(32)
        self.wake = threading.Event()
        self.scaffold_wake=threading.Event()
        self.rescan = threading.Event()
        self.ready = False
        self.error = ''
        self.provider_stamp = 0
        self.provider_cache = []
        self.provider_lock = threading.Lock()
        self.stop = threading.Event()
        self.activity_lock=threading.Lock()
        self.activity_at=0
        self.activity=[]

    def overview(self):
        import activity
        import sqlite3
        result=self.board.summary()
        with self.activity_lock:
            if time.monotonic()-self.activity_at>5:
                try:
                    self.activity=activity.recent_threads(self.root)
                except (ValueError,OSError,sqlite3.Error):
                    self.activity=[]
                self.activity_at=time.monotonic()
            sessions={s['id']:s for s in self.activity}
        for hooked in result['sessions']:
            known=sessions.get(hooked['id'],{})
            latest=hooked if hooked['seen']>=known.get('seen',0) else known
            sessions[hooked['id']]={**hooked,**latest,'parent':hooked['parent'] or known.get('parent',''),
                'role':known.get('role') or hooked['role'] or ('Subagent' if hooked['parent'] or known.get('parent') else 'Primary agent'),'model':latest.get('model') or hooked.get('model') or known.get('model'),
                'source':latest.get('source') or 'Native hook'}
        result['sessions']=sorted(sessions.values(),key=lambda s:s['seen'],reverse=True)
        return result

    def draft(self,drafting):
        import card_details as details
        with self.board.transaction() as db:
            condition="adr_state='queued'" if drafting else "adr_state='ready' AND plan_state='queued'"
            row=db.execute(f'SELECT id,adr_state,planner,plan_state FROM card_info WHERE {condition} ORDER BY rowid LIMIT 1').fetchone()
            if not row:
                return False
            column='adr_state' if drafting else 'plan_state'
            db.execute(f"UPDATE card_info SET {column}='running' WHERE id=?",(row['id'],))
            self.board.bump(db)
        state,note='ready',''
        activation = None
        model = ''
        try:
            card=self.board.card(row['id'])
            checkout=Path(card['checkout'] or self.root)
            activation = next((a for a in card['activations'] if a['action'] in ('adr','create') and a['target']==(row['planner'] or '')),None)
            if activation:
                self.board.publish_history(activation['id'])
            if drafting:
                body=details.scaffold(card)
                if activation and activation['steer']:
                    body+='\n## Operator steering\n\n'+steering.quote_block(activation['steer'])+'\n'
            else:
                if not activation:
                    raise ValueError('This legacy request has no recorded prompt. Request a new planner.')
                spec=self.adapters._registry(self.folder,checkout).get(row['planner'])
                if not spec or not spec[1]:
                    raise ValueError('Selected planner is unavailable.')
                with tempfile.TemporaryDirectory(prefix='workboard-adr-') as folder:
                    packet={'instructions':activation['prompt'],
                            'title':self.adapters._clean(card['title'],300),'brief':self.adapters._clean(details.scaffold(card),12000)}
                    response,model=self.adapters._answer(row['planner'],spec,packet,Path(folder),lambda raw:self.board.packet(activation['id'],raw))
                self.board.provider_reply(activation['id'],response,model)
                body=response.get('draft')
                if response['state']!='passed' or not isinstance(body,str) or not body.strip() or len(body)>40000:
                    raise ValueError('Planner returned an incomplete ADR draft.')
                body='# Planning draft for '+card['id']+'\n\n'+body.strip()+'\n'
                note=(row['planner']+' · '+(model or 'model unreported'))
            details.publish(checkout,row['id'],body,planned=not drafting)
        except Exception as exc:
            state,note='blocked',str(exc)[:400]
        with self.board.transaction() as db:
            db.execute(f'UPDATE card_info SET {column}=?,plan_note=? WHERE id=?',(state,note,row['id']))
            if drafting and state=='blocked':
                db.execute("UPDATE card_info SET plan_state='blocked' WHERE id=? AND plan_state='queued'",(row['id'],))
            if activation and (not drafting or state=='blocked' or not row['planner']):
                outcome = note if state=='blocked' else 'Draft written to '+details.adr_path(row['id'],planned=not drafting)
                steering.update(db,activation['id'],state,outcome,model)
            self.board.bump(db)
        self.board.publish_history()
        if drafting and row['planner']:
            self.wake.set()
        return True

    def scaffolds(self):
        while not self.stop.is_set():
            self.scaffold_wake.clear()
            if not self.draft(True):
                self.scaffold_wake.wait(15)

    def inventory(self):
        with self.provider_lock:
            if time.monotonic()-self.provider_stamp > 15 or not self.provider_cache:
                self.provider_cache = self.adapters.providers(self.folder)
                self.provider_stamp = time.monotonic()
            return self.provider_cache

    def refresh(self):
        while not self.stop.is_set():
            self.rescan.clear()
            try:
                self.board.publish_history()
                self.board.ingest()
                self.ready = True
                self.error = ''
            except Exception as exc:
                self.error = 'Ingest: '+str(exc)[:500]
                print(self.error, file=sys.stderr, flush=True)
            self.rescan.wait(90)
            self.stop.wait(.5)

    def worker(self):
        while not self.stop.is_set():
            self.wake.clear()
            job = self.board.next_review()
            if not job:
                if self.draft(False):
                    continue
                self.wake.wait(15)
                continue
            try:
                card = self.board.card(job['card'])
                active = next((a for a in card['activations'] if a['id']==job['id']),None)
                if not active:
                    raise ValueError('This legacy review has no recorded prompt. Request a new review.')
                self.board.publish_history(job['id'])
                job['prompt'] = active['prompt']
                if self.board.snapshot(card) != job['snapshot']:
                    result = {'state':'incomplete','summary':'The checkout changed before the review started. Request a check of the current revision.'}
                else:
                    result = self.adapters.run_review(Path(card['checkout'] or self.root),self.folder,job,card,lambda raw:self.board.packet(job['id'],raw),lambda answer,model:self.board.provider_reply(job['id'],answer,model))
                stale = self.board.snapshot(card) != job['snapshot']
            except Exception as exc:
                result = {'state':'blocked','summary':str(exc)[:900]}
                stale = True
            self.board.finish(job,result,stale)
            self.board.publish_history()

    def reference(self, key, index):
        card = self.board.card(key)
        refs = card['refs']
        if not 0 <= index < len(refs):
            raise ValueError('Unknown reference.')
        ref = refs[index]
        relative = ref.get('path')
        if not relative:
            return {'text':ref.get('note') or ref['label']}
        checkout = Path(card['checkout'] or self.root)
        path = (checkout/relative).resolve()
        if not path.is_relative_to(checkout):
            raise ValueError('Reference is outside this checkout.')
        parts = path.relative_to(checkout).parts
        if any(part.lower() in {'.git','.envs','.aws','.ssh','.reference','node_modules'} or part.lower().startswith('.env') for part in parts):
            raise ValueError('Contents of this reference stay private.')
        if path.suffix.lower() not in {'.md','.txt','.ts','.tsx','.js','.mjs','.cjs','.py','.css','.astro','.toml','.sql','.sh','.ps1','.yaml','.yml','.json','.html'}:
            return {'text':f'{relative}. Inspect this format in its native viewer.'}
        sha = ref.get('sha','') if ref.get('kind')=='file' else ''
        if re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}',sha):
            blob = sha+':'+relative
            size = git(checkout,'cat-file','-s',blob,check=False).strip()
            if not size.isdigit():
                return {'text':f'{relative} is absent at {sha}. This commit records a removal or a change of path.'}
            if int(size)>2_000_000:
                return {'text':f'{relative} at {sha} is larger than the preview limit.'}
            source = io.StringIO(git(checkout,'cat-file','blob',blob).decode('utf-8-sig','replace'))
        elif path.is_file():
            source = path.open('r',encoding='utf-8-sig',errors='replace')
        else:
            return {'text':f'{relative} is a directory or is no longer present in this checkout.'}
        start = max(1, int(ref.get('line') or 1))
        lines = []
        with source:
            for number, line in enumerate(source, 1):
                if number < start:
                    continue
                if number >= start+45:
                    break
                lines.append(f'{number:>5}  {line.rstrip()[:1000]}')
        return {'text':(f'At commit {sha}\n' if sha else '')+'\n'.join(lines)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    @property
    def service(self):
        return self.server.service

    def valid_host(self):
        return self.headers.get('Host','') in {f'127.0.0.1:{self.server.server_port}',f'localhost:{self.server.server_port}'}

    def origin_ok(self):
        origin = self.headers.get('Origin')
        own = 'http://' + self.headers.get('Host','')
        if not origin or origin == own:
            return True
        allowed = read_json(self.service.folder/'origins.json',[])
        return isinstance(allowed,list) and origin in allowed and urlparse(origin).hostname in ('127.0.0.1','localhost','::1')

    def headers_for(self, content_type, size=None, status=200):
        self.send_response(status)
        self.send_header('Content-Type',content_type)
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Frame-Options','DENY')
        if self.headers.get('Origin') and self.origin_ok():
            self.send_header('Access-Control-Allow-Origin',self.headers['Origin'])
            self.send_header('Vary','Origin')
        if size is not None:
            self.send_header('Content-Length',str(size))

    def answer(self, value, status=200):
        body = json.dumps(value,ensure_ascii=True).encode()
        self.headers_for('application/json',len(body),status)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if not self.valid_host() or not self.origin_ok():
            return self.answer({'error':'Local origin required.'},403)
        self.headers_for('text/plain',0,204)
        self.send_header('Access-Control-Allow-Methods','GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers','Content-Type, X-Board-Token')
        self.end_headers()

    def do_GET(self):
        if not self.valid_host() or not self.origin_ok():
            return self.answer({'error':'Local origin required.'},403)
        location = urlparse(self.path)
        query = parse_qs(location.query)
        service = self.service
        try:
            if location.path in ASSETS:
                name, mime = ASSETS[location.path]
                raw = (HERE/'web'/name).read_bytes()
                self.headers_for(mime+'; charset=utf-8',len(raw))
                self.end_headers()
                self.wfile.write(raw)
            elif location.path == '/api/health':
                self.answer({'instance':service.instance,'ready':service.ready,'error':service.error})
            elif location.path == '/api/token':
                self.answer({'token':service.token})
            elif location.path == '/api/board':
                self.answer({**service.overview(),'providers':service.inventory(),
                             'profiles':service.adapters.profiles(),'url':self.server.url,
                             'ready':service.ready,'error':service.error})
            elif location.path == '/api/card':
                self.answer(service.board.card(query['id'][0]))
            elif location.path == '/api/reference':
                self.answer(service.reference(query['id'][0],int(query['index'][0])))
            elif location.path == '/api/events':
                self.headers_for('text/event-stream')
                self.end_headers()
                previous = None
                while not service.stop.is_set():
                    revision = service.board.revision()
                    if revision != previous:
                        self.wfile.write(f'id: {revision}\ndata: {json.dumps({"revision":revision})}\n\n'.encode())
                        previous = revision
                    else:
                        self.wfile.write(b': connected\n\n')
                    self.wfile.flush()
                    with service.board.condition:
                        service.board.condition.wait(timeout=12)
            else:
                self.answer({'error':'Unknown route.'},404)
        except (ConnectionError, socket.timeout):
            pass
        except (ValueError, KeyError, IndexError) as exc:
            self.answer({'error':str(exc)},400)

    def do_POST(self):
        service = self.service
        if not self.valid_host() or not self.origin_ok() or not secrets.compare_digest(self.headers.get('X-Board-Token',''),service.token):
            return self.answer({'error':'Use the local board session.'},403)
        try:
            length = int(self.headers.get('Content-Length','0'))
            if not 1 <= length <= 128000:
                raise ValueError('Request body is too large or empty.')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data,dict):
                raise ValueError('Expected a JSON object.')
            action = self.path.removeprefix('/api/')
            previewing = action=='preview'
            if previewing:
                action = data.pop('action','')
                if action not in ('steer','review','move','complete','adr','create','archive','claim','release'):
                    raise ValueError('Choose a card action to preview.')
            if action=='packet':
                with service.board.connection() as db:
                    row=db.execute('SELECT packet FROM activations WHERE card=? AND id=?',(data['id'],data['activation'])).fetchone()
                if not row or not row['packet']:
                    raise ValueError('No provider packet was prepared for this activation.')
                return self.answer({'packet':row['packet']})
            if action=='settings' and data.get('reviewer') and not any(p['id']==data['reviewer'] and p['available'] for p in service.inventory()):
                raise ValueError('Choose an available default reviewer.')
            if action=='hook-status':
                from hook_status import inspect
                return self.answer(inspect(service.root))
            if action in ('claim','create','checkpoint') and data.get('checkout'):
                checkout, common = repository(data['checkout'])
                if common != service.common:
                    raise ValueError('Select a worktree belonging to this repository.')
                data['checkout'] = str(checkout)
            if action == 'ingest':
                changed = service.board.ingest(force=True)
                return self.answer({'changed':changed})
            if action == 'stop':
                self.answer({'stopping':True})
                service.stop.set()
                service.rescan.set()
                service.wake.set()
                threading.Thread(target=self.server.shutdown,daemon=True).start()
                return
            if action == 'presence':
                worktree,common=repository(data['worktree'])
                if common!=service.common:
                    raise ValueError('Presence belongs to a different repository.')
                service.board.presence(data['session'],data['provider'],data.get('model',''),worktree,data['event'],data.get('parent',''),data.get('role',''))
                if data['event']=='PostToolUse':
                    service.board.record_paths(data['session'],data['worktree'],data.get('paths',[]))
                if data['event'] in ('SessionStart','Stop','SessionEnd'):
                    service.rescan.set()
                # Claude accepts added context after a tool call too, so a steer reaches a
                # Claude agent mid-turn instead of waiting for the person's next prompt.
                delivering = ('SessionStart','UserPromptSubmit','SubagentStart') + (('PostToolUse',) if data.get('provider')=='claude' else ())
                prompts = service.board.inbox(data['session'],worktree) if data['event'] in delivering else []
                if prompts:
                    service.board.publish_history()
                return self.answer({'recorded':True,'instructions':prompts})
            if action == 'review':
                if not data.get('provider'):
                    with service.board.connection() as db:
                        preferred=service.board.meta(db,'reviewer')
                    available=[p['id'] for p in service.inventory() if p['available']]
                    data['provider']=preferred or ('codex' if 'codex' in available else next(iter(available),''))
                data['profile']=data.get('profile') or 'general'
                if not any(p['id']==data['provider'] and p['available'] for p in service.inventory()):
                    raise ValueError('Selected reviewer unavailable. Choose an available provider.')
                if not any(item['id']==data['profile'] for item in service.adapters.profiles()):
                    raise ValueError('Unknown profile.')
                if not previewing and (not isinstance(data.get('request_id'), str) or not 1 <= len(data['request_id']) <= 120):
                    raise ValueError('A review request needs a unique ID.')
                if not previewing:
                    data['snapshot'] = service.board.snapshot(service.board.card(data['id']))
            if action=='create':
                if 'create_adr' not in data:
                    with service.board.connection() as db:
                        data['create_adr']=service.board.meta(db,'draft_default')!='off'
            if action in ('adr','create') and data.get('planner') and (not data.get('create_adr',True) or not any(p['id']==data['planner'] and p['available'] for p in service.inventory())):
                raise ValueError('Choose an available planner and enable the ADR draft.')
            if previewing:
                return self.answer(service.board.preview(action,data))
            result = service.board.mutate(action,data)
            if result.get('activation'):
                try:
                    service.board.publish_history(result['activation'])
                except ValueError as exc:
                    result['warning']=str(exc)
                if action=='claim' and not result.get('warning'):
                    with service.board.connection() as db:
                        result['instruction']=db.execute('SELECT prompt FROM activations WHERE id=?',(result['activation'],)).fetchone()[0]
                    if data.get('delivery')=='cli':
                        service.board.inbox(data['owner'],data['checkout'],result['activation'])
                        service.board.publish_history(result['activation'])
                if action=='checkpoint' and data.get('delivery')=='cli' and data.get('checkout'):
                    instructions = service.board.inbox(data['owner'],data['checkout'],checkpoint_card=data['id'])
                    if instructions:
                        result['instructions'] = instructions
                        service.board.publish_history()
            if action in ('review','create','adr'):
                service.wake.set()
                if action in ('create','adr'):
                    service.scaffold_wake.set()
            self.answer(result)
        except Conflict as exc:
            self.answer({'error':str(exc)},409)
        except (ValueError,KeyError,TypeError) as exc:
            self.answer({'error':str(exc)},400)
        except Exception as exc:
            self.answer({'error':'Request failed: '+str(exc)[:400]},500)


def serve(root, folder):
    with exclusive(folder) as leader:
        if not leader:
            return
        service = Service(root,folder)
        previous = read_json(folder/'endpoint.json',{})
        default_port = 19000 + int(hashlib.sha256(str(folder).encode()).hexdigest()[:6],16)%9000
        try:
            server = WorkServer(('127.0.0.1',int(previous.get('port',default_port))),Handler)
        except OSError:
            server = WorkServer(('127.0.0.1',0),Handler)
        server.service = service
        server.url = f'http://127.0.0.1:{server.server_port}'
        record = {'url':server.url,'port':server.server_port,'instance':service.instance,'root':str(root),'pid':os.getpid()}
        write_record(folder/'endpoint.json',record)
        service.board.recover()
        with service.board.transaction() as db:
            db.execute("UPDATE card_info SET adr_state='queued' WHERE adr_state='running'")
            db.execute("""UPDATE activations SET state='interrupted',outcome='Service stopped during planning.',exported=0,updated=?
                WHERE state IN ('queued','launcher requested') AND action IN ('adr','create') AND card IN (SELECT id FROM card_info WHERE plan_state='running')""",(time.time(),))
            db.execute("UPDATE card_info SET plan_state='interrupted',plan_note='Service stopped during the provider call.' WHERE plan_state='running'")
        for target in (service.refresh,service.worker,service.scaffolds):
            threading.Thread(target=target,daemon=True).start()
        with server:
            server.serve_forever()


def start(root, folder):
    endpoint = live_endpoint(folder)
    if endpoint:
        return endpoint
    options = {}
    if os.name == 'nt':
        options['creationflags'] = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        options['start_new_session'] = True
    with (folder/'service.log').open('ab') as log:
        process = subprocess.Popen([sys.executable,'-B',str(HERE/'board.py'),'--root',str(root),'serve'],
                                   cwd=root,stdin=subprocess.DEVNULL,stdout=log,stderr=log,**options)
    for attempt in range(50):
        endpoint = live_endpoint(folder)
        if endpoint:
            return endpoint
        if process.poll() not in (0,None):
            break
        time.sleep(.1)
    raise RuntimeError(f'Service startup failed. See {folder / "service.log"}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',default='.')
    parser.add_argument('action',choices=['start','serve','status','url','pair','ingest','stop','hook','hook-status','claim','next','checkpoint','release','card','create','paths'])
    parser.add_argument('argument',nargs='?')
    parser.add_argument('--owner')
    parser.add_argument('--note')
    parser.add_argument('--path',action='append',help='With paths: one owned path, repeatable; none clears them.')
    args = parser.parse_args()
    if args.action == 'hook' and os.environ.get('AGENT_WORKBOARD_REVIEW'):
        return
    payload = {}
    if args.action == 'hook':
        payload = json.loads(sys.stdin.buffer.read().decode('utf-8-sig'))
    root, common = repository(payload.get('cwd') or args.root)
    if args.action == 'hook-status':
        from hook_status import inspect
        print(json.dumps(inspect(root), indent=2))
        return
    folder = local_dir(common, root)
    folder.mkdir(parents=True,exist_ok=True)
    if args.action == 'serve':
        return serve(root,folder)
    if args.action in ('status','stop','url'):
        endpoint = live_endpoint(folder)
        if not endpoint:
            print(f'Board offline. State: {folder}')
            return
    else:
        endpoint = start(root,folder)
    url = endpoint['url']
    if args.action in ('start','url'):
        print(url)
    elif args.action=='pair':
        origin = (args.argument or 'http://127.0.0.1:5500').rstrip('/')
        if not re.fullmatch(r'https?://(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}',origin) or not urlparse(origin).port:
            raise ValueError('Use an exact loopback Live Server origin and port.')
        location = folder/'origins.json'
        allowed = read_json(location,[])
        if not isinstance(allowed,list) or not all(isinstance(item,str) for item in allowed):
            raise ValueError(f'Repair the JSON array in {location}.')
        if origin not in allowed:
            write_record(location,[*allowed,origin])
        from urllib.parse import quote
        print(f'{origin}/scripts/agent-workboard/web/index.html?api='+quote(url,safe=''))
    elif args.action == 'status':
        board = request(url+'/api/board')
        print(json.dumps({'url':url,'state_dir':str(folder),'ready':board['ready'],'error':board['error'],
                          'cards':len(board['cards']),'archived':sum(bool(card['archived']) for card in board['cards']),
                          'providers':board['providers'],'profiles':board['profiles']},indent=2))
    elif args.action=='card':
        from urllib.parse import quote
        print(json.dumps(request(url+'/api/card?id='+quote(args.argument or '')),indent=2))
    else:
        token = request(url+'/api/token')['token']
        if args.action=='hook':
            provider = args.argument
            session = payload.get('session_id','')
            if session:
                event = payload.get('hook_event_name','')
                inputs = payload.get('tool_input',{})
                paths = []
                if event=='PostToolUse' and isinstance(inputs,dict):
                    tool = str(payload.get('tool_name','')).lower()
                    if tool in ('write','edit','multiedit') and isinstance(inputs.get('file_path'),str):
                        paths.append(inputs['file_path'])
                    elif 'apply_patch' in tool:
                        patch = inputs.get('patch') or inputs.get('input') or ''
                        paths = re.findall(r'^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$',str(patch),re.MULTILINE)
                agent=payload.get('agent_id') or session
                parent=f'{provider}:{session}' if agent!=session else ''
                model=payload.get('model','')
                if provider=='claude' and not isinstance(model,str):
                    model=str((model or {}).get('id','')) if isinstance(model,dict) else ''
                if provider=='claude' and not model:
                    # Claude omits the model from most hook inputs; its transcript names it.
                    model=transcript_model(payload.get('agent_transcript_path') if parent else payload.get('transcript_path'))
                receipt = request(url+'/api/presence',{'session':f'{provider}:{agent}','parent':parent,'role':payload.get('agent_type',''),
                                           'provider':provider,'model':model,'worktree':str(root),'event':event,'paths':paths},token)
                if event=='SubagentStop' and provider=='claude':
                    print('{}')
                instructions=receipt.get('instructions',[])
                if event in ('SessionStart','SubagentStart'):
                    # A subagent gets its own owner too, so it can claim the card its brief names.
                    instructions.insert(0,f'Agent Workboard: {url}. Session {provider}:{agent}. For authorized parallel work use board.py claim CARD --owner {provider}:{agent}; if busy choose independent work.')
                if instructions:
                    print(json.dumps({'hookSpecificOutput':{'hookEventName':event,'additionalContext':'\n\n'.join(instructions)}}))
        elif args.action=='next':
            from urllib.error import HTTPError
            from urllib.parse import quote
            for key in (args.argument or '').split(','):
                if not key:
                    continue
                card = request(url+'/api/card?id='+quote(key.strip()))
                if card.get('group') or card['archived'] or card['stage']!='Ready' or card['owner']:
                    continue
                try:
                    result = request(url+'/api/claim',{'id':card['id'],'version':card['version'],'owner':args.owner or '', 'checkout':str(root),'delivery':'cli'},token)
                    print(json.dumps(result))
                    return
                except HTTPError as exc:
                    if exc.code != 409:
                        raise
            print(json.dumps({'id':None,'reason':'No available independent assignment among the supplied cards.'}))
        elif args.action in ('claim','release','checkpoint'):
            from urllib.parse import quote
            card = request(url+'/api/card?id='+quote(args.argument or ''))
            print(json.dumps(request(url+'/api/'+args.action,{'id':card['id'],'version':card['version'],'owner':args.owner or '','checkout':str(root),'note':args.note,'delivery':'cli'},token)))
        elif args.action=='paths':
            from urllib.parse import quote
            card = request(url+'/api/card?id='+quote(args.argument or ''))
            print(json.dumps(request(url+'/api/paths',{'id':card['id'],'version':card['version'],'owner':args.owner or '','scopes':args.path or []},token)))
        elif args.action=='create':
            print(json.dumps(request(url+'/api/create',{**json.loads(sys.stdin.buffer.read().decode('utf-8-sig')),'checkout':str(root)},token)))
        else:
            print(json.dumps(request(url+'/api/'+args.action,{},token,timeout=180)))


if __name__=='__main__':
    try:
        main()
    except (ValueError,KeyError,OSError,RuntimeError,subprocess.SubprocessError) as error:
        message = str(error)
        try:
            # An HTTP error from the service carries its reason in the JSON body.
            reason = json.loads(error.read().decode('utf-8')).get('error') if hasattr(error,'read') else ''
            if reason:
                message = f'{message}: {reason}'
        except (OSError, ValueError, AttributeError):
            pass
        if 'hook' in sys.argv:
            print('Agent Workboard unavailable: '+message[:250],file=sys.stderr)
        else:
            sys.exit(message)
