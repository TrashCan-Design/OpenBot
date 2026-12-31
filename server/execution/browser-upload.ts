import { defaultRunner, vpsDockerArgs, type VpsCommandRunner } from "../vps-computer.ts";

const inspect = String.raw`import hashlib,json,os,stat,sys
name,expected=json.load(sys.stdin)
folder='/home/cua/OpenBot-uploads'
if os.path.realpath(folder)!=folder: sys.exit(1)
root=os.open(folder,os.O_DIRECTORY|os.O_NOFOLLOW)
st=os.fstat(root)
if st.st_uid!=os.getuid() or st.st_mode&0o077: sys.exit(1)
with os.fdopen(os.open(name,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW,dir_fd=root),'rb') as f:
 st=os.fstat(f.fileno())
 if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink!=1 or st.st_mode&0o022 or not 0<st.st_size<=16777216: sys.exit(1)
 if hashlib.sha256(f.read(16777217)).hexdigest()!=expected: sys.exit(1)
 print('approved')`;

export async function approvedUpload(alias: string, container: string, name: string, sha256: string, run: VpsCommandRunner = defaultRunner) {
  if (!/^[\w -]{1,100}\.(pdf|docx|txt|png|jpe?g)$/i.test(name) || !/^[a-f0-9]{64}$/.test(sha256) ||
      !/^[a-f0-9]{64}$/.test(container)) throw new Error("Invalid browser upload");
  const args = vpsDockerArgs(alias, ["exec", "-i", "-u", "cua", container, "/opt/venv/bin/python", "-I", "-c", inspect]);
  const result = await run(args, { input: JSON.stringify([name, sha256]), timeoutMs: 8000 });
  if (result.stdout.trim() !== "approved") throw new Error("Check the approved file on the shared desktop");
  return "/home/cua/OpenBot-uploads/" + name;
}
