export const GUEST_PROBE = `import os,sys,subprocess,json
if os.uname().machine != 'x86_64': raise RuntimeError('unverified native architecture')
for p in ['/usr/local/bin/qutebrowser','/usr/bin/socat','/usr/bin/sqlite3','/etc/qutebrowser/config.py']:
 if not os.path.isfile(p): raise RuntimeError('missing native prerequisite')
print(json.dumps({'qute':subprocess.check_output(['/opt/openbot-browser/bin/python','-c','import importlib.metadata; print(importlib.metadata.version("qutebrowser"))'],text=True).strip()}))`;

const GUEST_OWNER_CHECK = `def reconcile_owner(profile,root):
 owner=os.path.join(root,'.openbot-owner')
 try: before=os.lstat(owner)
 except FileNotFoundError: return
 if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_nlink!=1 or before.st_mode & 0o077: raise RuntimeError('invalid existing profile owner')
 try:
  handle=os.open(owner,os.O_RDONLY|os.O_NOFOLLOW)
  with os.fdopen(handle) as source: previous=json.loads(source.read(65537))
 except (ValueError,UnicodeError): previous={}
 pid=previous.get('pid',previous.get('launcherPid')); born=previous.get('start',previous.get('launcherStart'))
 if isinstance(pid,int) and pid>1 and isinstance(born,str):
  try:
   fields=open('/proc/'+str(pid)+'/stat').read().rsplit(')',1)[1].split()
   if fields[0] not in ['Z','X'] and fields[19]==born: raise RuntimeError('the existing profile owner is still alive')
  except FileNotFoundError: pass
 for name in os.listdir('/proc'):
  if not name.isdecimal() or int(name)==os.getpid(): continue
  base='/proc/'+name
  fields=None
  try:
   fields=open(base+'/stat').read().rsplit(')',1)[1].split()
   if fields[0] in ['Z','X'] or os.stat(base).st_uid!=os.getuid(): continue
   inaccessible=False
   for number in os.listdir(base+'/fd'):
    try:
     target=os.readlink(base+'/fd/'+number).removesuffix(' (deleted)')
     if target==profile or target.startswith(profile+'/'): raise RuntimeError('the profile still has a live process')
    except FileNotFoundError: pass
    except PermissionError: inaccessible=True
   if inaccessible: raise PermissionError('native profile descriptors are inaccessible')
  except FileNotFoundError: pass
  except PermissionError:
   try:
    command=open(base+'/cmdline','rb').read().split(bytes([0]))
    current=open(base+'/stat').read().rsplit(')',1)[1].split()
    if current[0] in ['Z','X']: continue
    if fields is None or current[19]!=fields[19] or not command[0]: raise
    if any(os.path.basename(arg).lower().startswith((b'qutebrowser',b'qtwebengine',b'python')) or arg==os.fsencode(profile) or arg.startswith(os.fsencode(profile) + b'/') for arg in command): raise
   except FileNotFoundError: pass
 if os.lstat(owner).st_ino!=before.st_ino: raise RuntimeError('profile owner changed during reconciliation')
 os.unlink(owner)`;

function guardedGuestLaunch(body: string): string {
  const [imports, ...lines] = body.split("\n");
  return `${imports}\nspawned=False\ntry:\n${lines.map(line => ` ${line}`).join("\n")}\nexcept Exception as error:\n print(json.dumps({'uncertain':True} if spawned else {'refused':True,'reason':str(error)}),flush=True)`;
}

// Qt WebEngine 6.140's application-proxy path bypasses loopback and ignores Chromium's proxy preferences.
export const QUTE_BOOTSTRAP = `import sys,runpy,importlib.metadata
from qutebrowser.misc import earlyinit
if importlib.metadata.version('qutebrowser')!='3.7.0' or earlyinit.early_init.__module__!='qutebrowser.misc.earlyinit': raise RuntimeError('unverified browser initialization')
original_early_init=earlyinit.early_init
def native_early_init(args):
 original_early_init(args)
 from qutebrowser.browser.network import proxy
 from qutebrowser.qt.network import QNetworkProxyFactory
 if proxy.init.__module__!='qutebrowser.browser.network.proxy' or proxy.init.__name__!='init': raise RuntimeError('unverified browser proxy initialization')
 original_proxy_init=proxy.init
 def native_proxy_init():
  original_proxy_init()
  QNetworkProxyFactory.setUseSystemConfiguration(True)
  if not QNetworkProxyFactory.usesSystemConfiguration(): raise RuntimeError('browser proxy preferences unavailable')
 proxy.init=native_proxy_init
earlyinit.early_init=native_early_init
sys.argv=sys.argv[1:]
if sys.argv[0]!='/usr/local/bin/qutebrowser': raise RuntimeError('unverified browser entry point')
runpy.run_path(sys.argv[0],run_name='__main__')`;

export const GUEST_LAUNCH = guardedGuestLaunch(`import os,sys,socket,json,subprocess,time,stat
${GUEST_OWNER_CHECK}
profile,generation,proxy,bot_digest,session=sys.argv[1:]
os.makedirs(profile,mode=0o700,exist_ok=True)
s=os.lstat(profile)
if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077: raise RuntimeError('profile is not private')
profile_fd=os.open(profile,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
if os.fstat(profile_fd).st_ino!=s.st_ino or os.fstat(profile_fd).st_dev!=s.st_dev: raise RuntimeError('profile changed before launch')
root='/proc/self/fd/'+str(profile_fd)
marker=os.path.join(root,'.openbot-profile'); expected_marker='openbot-qutebrowser-v1\\n'+bot_digest+'\\n'+session+'\\nteam\\n'
try:
 marker_fd=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
except FileExistsError:
 marker_fd=os.open(marker,os.O_RDONLY|os.O_NOFOLLOW)
 with os.fdopen(marker_fd) as existing:
  marker_stat=os.fstat(existing.fileno())
  if marker_stat.st_uid!=os.getuid() or marker_stat.st_nlink!=1 or marker_stat.st_mode & 0o077 or existing.read(1025)!=expected_marker: raise RuntimeError('native profile recipient changed')
else:
 with os.fdopen(marker_fd,'w') as created: created.write(expected_marker); created.flush(); os.fsync(created.fileno())
reconcile_owner(profile,root)
owner=os.path.join(root,'.openbot-owner')
fd=os.open(owner,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
launcher_start=open('/proc/self/stat').read().rsplit(')',1)[1].split()[19]
os.write(fd,json.dumps({'launcherPid':os.getpid(),'launcherStart':launcher_start,'generation':generation}).encode()); os.fsync(fd)
probe=socket.socket(); probe.bind(('127.0.0.1',0)); port=probe.getsockname()[1]; probe.close()
args=['/usr/local/bin/qutebrowser','--no-err-windows','--config-py','/etc/qutebrowser/config.py','--basedir',profile,'--set','content.proxy','socks://127.0.0.1:'+proxy,'--set','content.proxy_dns_requests','true','--qt-flag','remote-debugging-address=127.0.0.1','--qt-flag','remote-debugging-port='+str(port),'--qt-flag','remote-allow-origins=http://127.0.0.1:'+str(port),'--qt-flag','proxy-server=socks5://127.0.0.1:'+proxy,'--qt-flag','proxy-bypass-list=<-loopback>','--qt-flag','webrtc-ip-handling-policy=disable_non_proxied_udp','--qt-flag','force-webrtc-ip-handling-policy=disable_non_proxied_udp','about:blank']
env={'HOME':'/home/cua','USER':'cua','DISPLAY':':1','XAUTHORITY':'/home/cua/.Xauthority','PATH':'/usr/local/bin:/usr/bin:/bin','QTWEBENGINE_DISABLE_SANDBOX':'1'}
bootstrap=${JSON.stringify(QUTE_BOOTSTRAP)}
script="import os,sys; fd=int(sys.argv[1]); args=sys.argv[2:]; base='/proc/'+str(os.getpid())+'/fd/'+str(fd); args[args.index('--basedir')+1]=base; os.environ.update({'HOME':base,'XDG_DATA_HOME':base+'/qt-data','XDG_CONFIG_HOME':base+'/qt-config','XDG_CACHE_HOME':base+'/qt-cache'}); os.execv('/opt/openbot-browser/bin/python',['/opt/openbot-browser/bin/python','-I','-c',"+repr(bootstrap)+",*args])"
try:
 with open(os.path.join(root,'browser.log'),'ab',buffering=0) as log: p=subprocess.Popen(['/opt/openbot-browser/bin/python','-I','-c',script,str(profile_fd),*args],pass_fds=(profile_fd,),stdin=subprocess.DEVNULL,stdout=log,stderr=log,env=env,start_new_session=True)
 spawned=True
 until=time.monotonic()+2
 while True:
  actual=[a.decode() for a in open('/proc/'+str(p.pid)+'/cmdline','rb').read().split(bytes([0]))[:-1]]
  if len(actual)>5 and actual[1:5]==['-I','-c',bootstrap,'/usr/local/bin/qutebrowser'] and '--basedir' in actual and actual[actual.index('--basedir')+1]=='/proc/'+str(p.pid)+'/fd/'+str(profile_fd): break
  if time.monotonic()>=until: raise RuntimeError('qutebrowser exec acknowledgement is uncertain')
  time.sleep(.01)
 start=open('/proc/'+str(p.pid)+'/stat').read().rsplit(')',1)[1].split()[19]
 record={'generation':generation,'pid':p.pid,'start':start,'args':actual,'port':port,'profileDevice':s.st_dev,'profileInode':s.st_ino,'profileFd':profile_fd}
 os.lseek(fd,0,os.SEEK_SET); os.ftruncate(fd,0); os.write(fd,json.dumps(record).encode()); os.fsync(fd)
 print(json.dumps(record),flush=True)
finally: os.close(fd); os.close(profile_fd)`);

export const GUEST_DISCOVER = `import sys,time,json,urllib.request
port=int(sys.argv[1]); deadline=time.monotonic()+8
while True:
 try:
  opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
  with opener.open('http://127.0.0.1:'+str(port)+'/json/version',timeout=.5) as response: print(response.read().decode()); break
 except Exception:
  if time.monotonic()>=deadline: raise
  time.sleep(.1)`;

export const GUEST_VERIFY = `import os,sys,json
expected=json.loads(sys.argv[1]); pid=expected['pid']
def identity(p):
 try:
  fields=open('/proc/'+str(p)+'/stat').read().rsplit(')',1)[1].split()
  return (fields[19],int(fields[1]),[a.decode() for a in open('/proc/'+str(p)+'/cmdline','rb').read().split(bytes([0]))[:-1]]) if fields[0] not in ['Z','X'] else None
 except FileNotFoundError: return None
live=identity(pid)
profile_stat=os.stat('/proc/'+str(pid)+'/fd/'+str(expected['profileFd']))
if profile_stat.st_dev!=expected['profileDevice'] or profile_stat.st_ino!=expected['profileInode']: raise RuntimeError('profile descriptor identity changed')
if not live or live[0]!=expected['start'] or live[2]!=expected['args']: raise RuntimeError('browser process identity changed')
table={}
for name in os.listdir('/proc'):
 if name.isdecimal():
  row=identity(int(name))
  if row: table[int(name)]=row
tree={pid}
while True:
 more={p for p,r in table.items() if p not in tree and r[1] in tree}
 if not more: break
 tree.update(more)
inodes=set()
for line in open('/proc/net/tcp').readlines()[1:]:
 fields=line.split(); address,port=fields[1].split(':')
 if int(port,16)==expected['port'] and fields[3]=='0A':
  if address!='0100007F': raise RuntimeError('browser endpoint is not loopback')
  inodes.add('socket:['+fields[9]+']')
for p in tree:
 try:
  for fd in os.listdir('/proc/'+str(p)+'/fd'):
   try:
    if os.readlink('/proc/'+str(p)+'/fd/'+fd) in inodes: print('verified'); sys.exit(0)
   except FileNotFoundError: pass
 except FileNotFoundError: pass
raise RuntimeError('browser does not own its CDP listener')`;

export const GUEST_STOP = `import os,sys,json,time,signal,sqlite3,stat,shutil
profile,generation,expected_record,purge,budget=sys.argv[1:]; expected_record=json.loads(expected_record); owner=os.path.join(profile,'.openbot-owner')
try:
 st=os.lstat(owner)
 if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink!=1: raise RuntimeError('invalid owner record')
 with open(owner) as f: saved=json.load(f)
except FileNotFoundError: sys.exit(0)
if saved['generation'] != generation or saved != expected_record: raise RuntimeError('foreign generation')
profile_stat=os.lstat(profile)
if profile_stat.st_dev!=saved['profileDevice'] or profile_stat.st_ino!=saved['profileInode']: raise RuntimeError('profile directory identity changed')
def identity(pid):
 try:
  raw=open('/proc/'+str(pid)+'/stat').read().rsplit(')',1)[1].split()
  if raw[0] in ['Z','X']: return None
  return (raw[19],int(raw[1]),open('/proc/'+str(pid)+'/cmdline','rb').read().split(bytes([0]))[:-1],int(raw[3]))
 except FileNotFoundError: return None
pid=saved['pid']; expected=[a.encode() for a in saved['args']]; live=identity(pid)
if live and (live[0]!=saved['start'] or live[2]!=expected): raise RuntimeError('process identity changed')
if live:
 owned_profile=os.stat('/proc/'+str(pid)+'/fd/'+str(saved['profileFd']))
 if owned_profile.st_dev!=saved['profileDevice'] or owned_profile.st_ino!=saved['profileInode']: raise RuntimeError('live process profile identity changed')
table={}
for name in os.listdir('/proc'):
 if name.isdecimal():
  row=identity(int(name))
  if row: table[int(name)]=row
tree={p:row for p,row in table.items() if row[3]==pid}
if live: tree[pid]=live
while True:
 more={p:r for p,r in table.items() if p not in tree and r[1] in tree}
 if not more: break
 tree.update(more)
def same(p,row):
 now=identity(p)
 return now and now[0]==row[0] and now[2]==row[2]
if live:
 os.kill(pid,signal.SIGTERM); until=time.monotonic()+min(3,max(0,float(budget)/1000-1.7))
 while time.monotonic()<until and same(pid,live): time.sleep(.05)
checkpoint_error=None
try:
 for relative in ['data/webengine/Cookies','data/webengine/Default/Cookies','data/Cache/Cookies']:
  db=os.path.join(profile,relative)
  if os.path.exists(db):
   if os.path.islink(db) or os.path.commonpath([os.path.realpath(db),os.path.realpath(profile)])!=os.path.realpath(profile): raise RuntimeError('foreign cookie database')
   with sqlite3.connect('file:'+db+'?mode=rw',uri=True,timeout=.5) as c: c.execute('PRAGMA wal_checkpoint(TRUNCATE);')
except Exception as error: checkpoint_error=error
finally:
 for p,row in reversed(list(tree.items())):
  if same(p,row):
   try: os.kill(p,signal.SIGKILL)
   except ProcessLookupError: pass
if checkpoint_error and purge!='purge': raise checkpoint_error
if os.lstat(owner).st_ino!=st.st_ino: raise RuntimeError('owner changed')
os.unlink(owner)
if purge=='purge':
 directory=os.open(profile,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  st=os.fstat(directory)
  if st.st_dev!=saved['profileDevice'] or st.st_ino!=saved['profileInode']: raise RuntimeError('profile changed before deletion')
  for name in os.listdir(directory):
   entry=os.stat(name,dir_fd=directory,follow_symlinks=False)
   if stat.S_ISDIR(entry.st_mode): shutil.rmtree(name,dir_fd=directory)
   else: os.unlink(name,dir_fd=directory)
  st=os.lstat(profile)
  if st.st_dev!=saved['profileDevice'] or st.st_ino!=saved['profileInode']: raise RuntimeError('profile changed during deletion')
  os.rmdir(profile)
 finally: os.close(directory)`;

export const GUEST_PROXY = `import socket,threading,sys,json,base64
lock=threading.Lock(); sockets={}; next_id=0
server=socket.socket(); server.bind(('127.0.0.1',0)); server.listen(32)
def send(message):
 with lock: sys.stdout.write(json.dumps(message)+'\\n'); sys.stdout.flush()
send({'ready':server.getsockname()[1]})
def read_client(identifier,client):
 try:
  while True:
   data=client.recv(32768)
   if not data: break
   send({'id':identifier,'data':base64.b64encode(data).decode()})
 finally:
  sockets.pop(identifier,None); client.close(); send({'id':identifier,'end':True})
def accept():
 global next_id
 while True:
  client,_=server.accept()
  if len(sockets)>=128: client.close(); continue
  next_id+=1; sockets[next_id]=client; send({'id':next_id,'open':True})
  threading.Thread(target=read_client,args=(next_id,client),daemon=True).start()
threading.Thread(target=accept,daemon=True).start()
try:
 for line in sys.stdin:
  if len(line)>131072: break
  message=json.loads(line); client=sockets.get(message['id'])
  if not client: continue
  if 'data' in message:
   try: client.sendall(base64.b64decode(message['data'],validate=True))
   except OSError: client.close()
  if message.get('end'):
   try: client.shutdown(socket.SHUT_RDWR)
   except OSError: pass
finally:
 server.close()
 for client in list(sockets.values()): client.close()`;

export const qutebrowserGuestPrograms = Object.freeze({ probe: GUEST_PROBE, launch: GUEST_LAUNCH, discover: GUEST_DISCOVER, verify: GUEST_VERIFY, stop: GUEST_STOP, proxy: GUEST_PROXY, owner: `import os,sys,stat,json\n${GUEST_OWNER_CHECK}\nprofile=sys.argv[1]; reconcile_owner(profile,profile)` });
