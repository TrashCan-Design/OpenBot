import { createHash } from "node:crypto";

export const FIREFOX_NOTICE = "Qutebrowser failed three infrastructure attempts. Switching to Firefox in this bot’s own profile. You may need to sign in again.";

export function desktopProfileKey(botId: string, session: string): string {
  if (!botId || !session) throw new Error("A browser profile needs a bot and session.");
  return createHash("sha256").update(JSON.stringify([botId, session])).digest("hex");
}

export type DesktopBrowser = "qutebrowser" | "firefox";
export interface DesktopWindow { pid: number; start: string; window: number; profileDevice: number; profileInode: number }

export function desktopWindow(raw: string): DesktopWindow | null {
  const result = JSON.parse(raw);
  if (result?.failed === true) return null;
  if (!Number.isSafeInteger(result?.profileDevice) || !Number.isSafeInteger(result.profileInode) || result.profileInode < 1 ||
    !Number.isSafeInteger(result.pid) || result.pid < 2 || !Number.isSafeInteger(result.window) || result.window < 1 ||
    typeof result.start !== "string" || !/^\d{1,32}$/.test(result.start)) throw new Error("Browser window identity was not confirmed.");
  return { pid: result.pid, start: result.start, window: result.window, profileDevice: result.profileDevice, profileInode: result.profileInode };
}

// Cua's XFCE image exposes window ownership through libwnck. Input remains with Cua.
export const desktopBrowserProgram = String.raw`import os,sys,stat,subprocess,ctypes as c,time,json,re,signal
browser,key,parent,proxy,action=sys.argv[1:6]
if browser not in ('firefox','qutebrowser') or not re.fullmatch('[0-9a-f]{64}',key): raise ValueError('invalid browser identity')
os.umask(0o077)
def private(path):
 try: os.mkdir(path,0o700)
 except FileExistsError: pass
 st=os.lstat(path)
 if not stat.S_ISDIR(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode & 0o077 or os.path.realpath(path)!=path: raise RuntimeError('browser directory is not private')
 return path
if parent:
 bot,session=sys.argv[6:]
 private(parent)
 marker=parent+'/.openbot-profile'
 expected='openbot-qutebrowser-v1\n'+bot+'\n'+session+'\nteam\n'
 try:
  with os.fdopen(os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'w') as f: f.write(expected)
 except FileExistsError:
  with os.fdopen(os.open(marker,os.O_RDONLY|os.O_NOFOLLOW)) as f:
   st=os.fstat(f.fileno())
   if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink!=1 or st.st_mode & 0o077 or f.read(1025)!=expected: raise RuntimeError('profile recipient changed')
else: parent=private('/home/cua/.ob-profiles')
# Qutebrowser 3.7 builds a Unix socket path under the profile. Linux limits it to 108 bytes.
home=private(parent+'/'+key[:32])
profile=private(home+'/'+browser[0])
flag='-profile' if browser=='firefox' else '--basedir'
def owner(pid):
 try:
  base='/proc/'+str(pid)
  fields=open(base+'/stat').read().rsplit(')',1)[1].split()
  if fields[0] in ('Z','X') or os.stat(base).st_uid!=os.getuid(): return
  args=open(base+'/cmdline','rb').read().split(bytes([0]))
  if flag.encode() not in args or args[args.index(flag.encode())+1]!=profile.encode(): return
  if browser=='firefox' and os.path.basename(args[0]) not in (b'firefox',b'firefox-esr'): return
  if browser=='qutebrowser' and b'/usr/local/bin/qutebrowser' not in args: return
  return fields[19]
 except (FileNotFoundError,ProcessLookupError): return
def stop(pid,start):
 if not start or owner(pid)!=start: return
 fd=os.pidfd_open(pid)
 try:
  if owner(pid)!=start: return
  signal.pidfd_send_signal(fd,signal.SIGTERM)
  until=time.monotonic()+4
  while owner(pid)==start:
   if time.monotonic()>until: raise RuntimeError('browser did not stop')
   time.sleep(.05)
 finally: os.close(fd)
if action!='open':
 record=json.loads(action)
 st=os.lstat(parent)
 if (st.st_dev,st.st_ino)!=(record['profileDevice'],record['profileInode']): raise RuntimeError('browser profile changed')
 stop(record['pid'],record['start'])
 print('stopped')
 sys.exit()
os.environ['DISPLAY']=':1'
os.environ['XAUTHORITY']='/home/cua/.Xauthority'
gtk=c.CDLL('libgtk-3.so.0')
wnck=c.CDLL('libwnck-3.so.0')
gtk.gtk_init(None,None)
class List(c.Structure): pass
List._fields_=[('data',c.c_void_p),('next',c.POINTER(List)),('prev',c.POINTER(List))]
wnck.wnck_screen_get_default.restype=c.c_void_p
wnck.wnck_screen_get_windows.restype=c.POINTER(List)
wnck.wnck_window_get_xid.restype=c.c_ulong
screen=c.c_void_p(wnck.wnck_screen_get_default())
def window(pid):
 while gtk.gtk_events_pending(): gtk.gtk_main_iteration()
 wnck.wnck_screen_force_update(screen)
 row=wnck.wnck_screen_get_windows(screen)
 while row:
  item=c.c_void_p(row.contents.data)
  if wnck.wnck_window_get_pid(item)==pid and wnck.wnck_window_get_window_type(item)==0:
   return wnck.wnck_window_get_xid(item)
  row=row.contents.next
def ready(pid,start):
 xid=window(pid)
 if xid and start and owner(pid)==start:
  st=os.lstat(parent)
  print(json.dumps(dict(pid=pid,start=start,window=xid,profileDevice=st.st_dev,profileInode=st.st_ino)))
  sys.exit()
for name in os.listdir('/proc'):
 if not name.isdecimal(): continue
 pid=int(name); start=owner(pid)
 if not start: continue
 if proxy: stop(pid,start)
 else:
  until=time.monotonic()+2
  while owner(pid)==start and time.monotonic()<until:
   ready(pid,start)
   time.sleep(.1)
  print('{"failed":true}')
  sys.exit()
env=dict(HOME=home,USER='cua',DISPLAY=':1',XAUTHORITY='/home/cua/.Xauthority',PATH='/usr/local/bin:/usr/bin:/bin',XDG_CONFIG_HOME=home+'/config',XDG_CACHE_HOME=home+'/cache',XDG_DATA_HOME=home+'/data')
if browser=='qutebrowser':
 env['QTWEBENGINE_DISABLE_SANDBOX']='1'
 env['QT_LINUX_ACCESSIBILITY_ALWAYS_ON']='1'
 env['QTWEBENGINE_CHROMIUM_FLAGS']='--force-renderer-accessibility'
 args=['/usr/local/bin/qutebrowser','--no-err-windows','--config-py','/etc/qutebrowser/config.py','--basedir',profile,'--set','window.title_format','{perc}[{protocol}://{host}] {current_title}{title_sep}qutebrowser','about:blank']
else:
 args=['/usr/bin/firefox-esr','-no-remote','-profile',profile,'about:blank']
 if proxy:
  prefs={'network.proxy.type':1,'network.proxy.socks':'127.0.0.1','network.proxy.socks_port':int(proxy),'network.proxy.socks_version':5,'network.proxy.socks_remote_dns':True,'network.proxy.no_proxies_on':'','network.proxy.allow_hijacking_localhost':True,'network.proxy.failover_direct':False,'network.trr.mode':5,'media.peerconnection.enabled':False,'network.dns.disablePrefetch':True}
  temp=profile+'/.openbot-prefs-'+os.urandom(12).hex()
  with os.fdopen(os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'w') as f:
   for k,v in prefs.items(): f.write('user_pref('+json.dumps(k)+', '+json.dumps(v)+');\n')
  os.replace(temp,profile+'/user.js')
try: child=subprocess.Popen(args,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
except FileNotFoundError:
 print('{"failed":true}')
 sys.exit()
until=time.monotonic()+12
while child.poll() is None:
 ready(child.pid,owner(child.pid))
 if time.monotonic()>until:
  child.terminate()
  child.wait(timeout=4)
  break
 time.sleep(.1)
print('{"failed":true}')`;
