"""Install per-user launchd and CLI files. Loading the service is a separate step."""
import os
import plistlib
from pathlib import Path
import shlex
import shutil

root = Path(__file__).resolve().parents[1]
home = Path.home()
node = shutil.which("node")
if not node or not (root / ".output/server/index.mjs").is_file():
    raise SystemExit("请先安装 Node 并构建项目")
cfg = home / "Library/LaunchAgents/com.guanshi.assistant.plist"
cli = home / ".local/bin/guanshi"
data = Path(os.getenv("ASHARE_DATA_DIR",root / ".data")).resolve()
data.mkdir(mode=0o700,parents=True,exist_ok=True)
env = {"HOME":str(home),"PATH":str(Path(node).parent)+":"+str(cli.parent)+":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin","HOST":"127.0.0.1","PORT":"3000","ASHARE_DATA_DIR":str(data)}
# Read optional provider credentials from a mode-0600 Node env file at startup.
args=[node,"--env-file-if-exists="+str(data / "service.env"),str(root / ".output/server/index.mjs")]
spec={"Label":"com.guanshi.assistant","ProgramArguments":args,"WorkingDirectory":str(root),"EnvironmentVariables":env,"RunAtLoad":True,"KeepAlive":True,"ThrottleInterval":10,"StandardOutPath":str(data/"service.stdout.log"),"StandardErrorPath":str(data/"service.stderr.log")}
def install(path, content, mode):
    path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_suffix(".installing")
    with temp.open("xb") as f:
        os.chmod(temp,mode)
        f.write(content)
    os.replace(temp,path)
install(cfg,plistlib.dumps(spec),0o600)
launcher="#!/bin/sh\nexport ASHARE_DATA_DIR="+shlex.quote(str(data))+"\nexec "+shlex.quote(node)+" --disable-warning=ExperimentalWarning "+shlex.quote(str(root/"scripts/guanshi.mjs"))+' "$@"\n'
install(cli,launcher.encode(),0o755)
print("已安装",cli,"和",cfg)
