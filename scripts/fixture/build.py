"""Build a minimal initramfs from trusted local binaries. No guest disk."""
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile

from runner import HOME, HERE, fingerprint

def build():
    if os.getuid()==0:
        raise SystemExit("Run as a normal user")
    HOME.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=HOME) as root:
        r=Path(root)
        for name in ("dev","tmp","proc","sys"):
            (r/name).mkdir(mode=0o755)
        sp.run(["gcc","-Wall","-Wextra","-Werror","-static","-O2","-o",r/"init",HERE/"init.c"],check=True)
        node="/usr/bin/node"
        shutil.copyfile(node,r/"node")
        shutil.copyfile(HERE/"guest.mjs",r/"guest.mjs")
        libs=re.findall(r"(/\S+) \(0x",sp.check_output(["ldd",node],text=True))
        for lib in libs:
            dst=r/lib.lstrip("/")
            dst.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(lib,dst)
        paths=sorted(r.rglob("*"))
        for f in paths:
            f.chmod(0o444 if f.name=="guest.mjs" else 0o555)
        with (HOME/"guest.cpio.tmp").open("wb") as out:
            sp.run(["cpio","--reproducible","-o","-H","newc","--owner=0:0"],
                   input="\n".join(str(p.relative_to(r)) for p in paths)+"\n",
                   text=True,cwd=root,stdout=out,check=True)
        for p in paths:
            if p.is_dir():p.chmod(0o755)
        (HOME/"guest.cpio.tmp").replace(HOME/"guest.cpio")
    print("Candidate",fingerprint())

if __name__=="__main__":
    build()
