"""Unprivileged QEMU controller. The VM has only a serial data channel."""
import base64
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import resource
import select
import signal
import subprocess as sp
import sys
import time

HERE = Path(__file__).resolve().parent
HOME = Path.home()/".local/share/relay-fixture-415"
USR = HOME/"runtime/usr"
LIB = USR/"lib/x86_64-linux-gnu"
QEMU = USR/"bin/qemu-system-x86_64"
BIOS = USR/"share/seabios/bios-256k.bin"
KERNEL = HOME/"runtime/boot/vmlinuz-6.8.0-155-generic"
IMAGE = HOME/"guest.cpio"
CERT = HOME/"verified.json"
ARGS = [str(QEMU), "-no-user-config", "-nodefaults", "-no-reboot",
        "-machine", "pc,accel=tcg", "-cpu", "max", "-smp", "1", "-m", "1024M",
        "-nic", "none", "-display", "none", "-monitor", "none", "-serial", "stdio",
        "-sandbox", "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
        "-L", str(USR/"share/qemu"), "-bios", str(BIOS),
        "-kernel", str(KERNEL), "-initrd", str(IMAGE),
        "-append", "console=ttyS0,115200 rdinit=/init quiet loglevel=0 panic=-1 random.trust_cpu=on"]
ENV = {"QEMU_MODULE_DIR":str(LIB/"qemu"),"LD_LIBRARY_PATH":str(LIB),"LANG":"C"}
def fingerprint():
    h=hashlib.sha256(json.dumps(ARGS).encode())
    for p in [HERE/"runner.py",HERE/"verify.py",HERE/"guest.mjs",HERE/"init.c",IMAGE,KERNEL,BIOS,QEMU,
              *sorted((USR/"share/qemu").rglob("*")),*sorted(LIB.rglob("*"))]:
        if p.is_symlink():
            h.update(str(p.relative_to(HOME)).encode()+os.readlink(p).encode())
        elif not p.is_dir():
            h.update(p.name.encode())
            with p.open("rb") as f:
                h.update(hashlib.file_digest(f,"sha256").digest())
    return h.hexdigest()

def limit(parent):
    if ctypes.CDLL(None).prctl(1,signal.SIGKILL,0,0,0) or os.getppid()!=parent:
        os._exit(1)
    os.sched_setaffinity(0,{min(os.sched_getaffinity(0))})
    resource.setrlimit(resource.RLIMIT_CPU,(80,80))
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    resource.setrlimit(resource.RLIMIT_FSIZE,(0,0))

class Refused(Exception): pass
class Cancelled(Exception): pass

def check(proof):
    if not (proof["cpus"]==1 and 768*2**20<proof["ram"]<=2**30
            and proof["scratch"]==32*2**20 and proof["links"]==["lo"]
            and set(proof["mounts"]) <= {"/","/proc","/sys","/tmp","/dev"}
            and proof["uid"]==65534 and proof["credentials"]==0 and proof["readonly"] is True):
        raise Refused()

def approved(pin):
    cert=json.loads(CERT.read_bytes())
    if (cert["pin"]!=pin or len(cert["checks"])!=4 or
        [c["mode"] for c in cert["checks"]]!=["success","strict","encoding","interrupt"] or
        not all(c["removed"] for c in cert["checks"])):
        raise Refused()
    for c in cert["checks"]:
        check(c["guest"])
    return cert["time"]

def run(pin,verify=None):
    if os.getuid()==0 or fingerprint()!=pin: raise Refused()
    if verify is None:approved(pin)
    with (HOME/"active.lock").open("a+") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        dirty=HOME/"unclean"
        if dirty.exists(): raise Refused()
        dirty.touch(exist_ok=False)
        parent=os.getpid()
        deadline=time.monotonic()+76
        proc=sp.Popen(ARGS,env=ENV,cwd=HOME,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL,
                      preexec_fn=lambda:limit(parent),start_new_session=True)
        try:
            def read(fd,until,cap):
                data=b""
                while len(data)<cap:
                    watch=[fd]
                    if verify is None and fd!=0: watch.append(0)
                    ready=select.select(watch,[],[],max(0,until-time.monotonic()))[0]
                    if not ready: raise TimeoutError()
                    if fd!=0 and 0 in ready:raise Cancelled()
                    chunk=os.read(fd,1024)
                    if not chunk:
                        if fd==0:raise Cancelled()
                        raise Refused()
                    data+=chunk
                    if b"\n" in data and len(data)<=cap:
                        return json.loads(data)
                raise Refused()

            proof=read(proc.stdout.fileno(),deadline,2048)["ready"]
            check(proof)
            if verify is None:
                print('{"ready":true}',flush=True)
                payload=read(0,deadline,12288)
            else:
                payload=verify(proof,proc.pid)
            packet=base64.b64encode(json.dumps(payload,ensure_ascii=False).encode())+b"\n"
            if len(packet)>16384:raise Refused()
            until=min(deadline,time.monotonic()+30)
            for start in range(0,len(packet),256):
                proc.stdin.write(packet[start:start+256])
                proc.stdin.flush()
                time.sleep(.025)
            try:
                result=read(proc.stdout.fileno(),until,8192)
                if (not isinstance(result,dict) or set(result)!={"job","outputs"}
                        or result["job"]!=payload["job"]):
                    raise Refused()
                values=result["outputs"]
                if (not isinstance(values,list) or len(values)!=len(payload["inputs"])
                        or not all(isinstance(s,str) and len(s.encode("utf-8"))<=768 for s in values)):
                    raise Refused()
                return {"outputs":values}
            except (Refused,ValueError,UnicodeError,RecursionError):
                # Malformed guest text is an invalid result, not a teardown failure.
                return {"error":"Output"}
        finally:
            proc.kill()
            proc.wait(timeout=4)
            if Path("/proc",str(proc.pid)).exists(): raise RuntimeError("cleanup")
            dirty.unlink()

def main():
    if sys.argv[-1]=="--check":
        pin=sys.argv[1]
        if (HOME/"unclean").exists() or fingerprint()!=pin or os.getuid()==0:
            raise Refused()
        print(approved(pin))
        return
    try:
        result=run(sys.argv[1])
    except Cancelled:
        result={"error":"Cancelled"}
    except TimeoutError:
        result={"error":"Timeout"}
    except Exception:
        result={"error":"Isolation"}
    if (HOME/"unclean").exists():result={"error":"Cleanup"}
    print(json.dumps(result,ensure_ascii=False),flush=True)

if __name__=="__main__":
    main()
