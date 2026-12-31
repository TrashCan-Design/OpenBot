import { z } from "zod";
import { defaultRunner, vpsDockerArgs, type VpsCommandRunner } from "../vps-computer.ts";

const evidence = z.object({
  url: z.string().optional(),
  texts: z.array(z.string().max(256)).max(512),
  fields: z.array(z.object({ label: z.string(), value: z.string().max(8001), focused: z.boolean() })).max(128),
});
export type BrowserEvidence = z.infer<typeof evidence>;

// Cua Driver 0.37 omits Qt static labels and some editable text. Read only the active
// application's accessibility metadata. Never treat web labels as browser chrome.
export const inspectPage = String.raw`import ctypes as c,os,json,sys
pid,title,labels,expected=json.load(sys.stdin)
os.environ.update(DISPLAY=':1',XAUTHORITY='/home/cua/.Xauthority')
a=c.CDLL('libatspi.so.0')
def call(n,rt,*args):
 fn=getattr(a,'atspi_'+n)
 fn.restype=rt
 return fn(*args)
p=c.c_void_p
def obj(n,*args):return p(call(n,p,*args))
def string(n,*args):return (call(n,c.c_char_p,*args,None) or b'').decode('utf-8','replace')
def children(x):
 size=call('accessible_get_child_count',c.c_int,x,None)
 if size<0 or size>3000:sys.exit(1)
 for i in range(size):
  child=obj('accessible_get_child_at_index',x,i,None)
  if child:yield child
def state(x,i):return bool(call('state_set_contains',c.c_int,obj('accessible_get_state_set',x),i))
call('init',c.c_int)
apps=[x for x in children(obj('get_desktop',0)) if call('accessible_get_process_id',c.c_int,x,None)==pid]
if len(apps)!=1:sys.exit(1)
frames=[x for x in children(apps[0]) if state(x,1) and string('accessible_get_name',x)==title]
if len(frames)!=1:sys.exit(1)
texts,fields,urls=[],[],[]
visited=0
def norm(s):return ' '.join(s.lower().split())
def key(s):return norm(s).removesuffix('(required)').rstrip(' :*')
names=set(map(key,labels))
wanted=set(map(norm,expected))
def visit(x,web=False,d=0):
 global visited
 visited+=1
 if visited>3000 or d>64:sys.exit(1)
 role=string('accessible_get_role_name',x)
 if role in ('document web','web document'):
  if web or not state(x,25):return
  web=True
 if role in ('tree','page tab list') and not web:return
 if state(x,25):
  name=string('accessible_get_name',x)
  if not web and role=='label' and d==2 and name.startswith('https://'):urls.append(name)
  if web:
   if role in ('password text','password') or any(k in norm(name) for k in ('captcha','verify you are','verification code','sign in to continue','one-time code')):sys.exit(1)
   if role in ('label','heading','static','paragraph','status bar') and norm(name) in wanted:texts.append(name)
   if role in ('text','entry','combo box') and key(name) in names:
    t=obj('accessible_get_text_iface',x)
    if not t:sys.exit(1)
    fields.append(dict(label=name,value=string('text_get_text',t,0,-1)[:8001],focused=state(x,12)))
 for child in children(x):visit(child,web,d+1)
visit(frames[0])
result=dict(texts=texts,fields=fields)
if len(urls)==1:result['url']=urls[0]
print(json.dumps(result))`;

export async function browserEvidence(alias: string, container: string, pid: number, title: string,
  labels: string[], expected: string[], run: VpsCommandRunner = defaultRunner) {
  const args = vpsDockerArgs(alias, ["exec", "-i", "-u", "cua", container, "/opt/venv/bin/python", "-I", "-c", inspectPage]);
  const result = await run(args, { input: JSON.stringify([pid, title, labels, expected]), timeoutMs: 8000 });
  const parsed = evidence.parse(JSON.parse(result.stdout));
  if (parsed.url && !title.startsWith("[" + new URL(parsed.url).protocol + "//" + new URL(parsed.url).hostname + "] ")) {
    delete parsed.url;
  }
  return parsed;
}
