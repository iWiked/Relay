"""Local operator acceptance test. Use synthetic data, never a Relay project."""
import json
import os
from pathlib import Path
import time
import uuid

from runner import CERT, HOME, Cancelled, fingerprint, run

def main():
    if os.getuid()==0:raise RuntimeError("Run as a normal user")
    pin=fingerprint()
    CERT.unlink(missing_ok=True)
    results=[]
    for mode in ("success","strict","encoding","interrupt"):
        interrupt=mode=="interrupt"
        start=time.monotonic()
        job=str(uuid.uuid4())
        evidence={}
        def ready(proof,pid):
            if len(os.sched_getaffinity(pid))!=1:
                raise RuntimeError("CPU affinity")
            evidence.update(pid=pid,guest=proof)
            if interrupt:raise Cancelled()
            if mode=="encoding":
                return {"job":job,"body":"export function serializeCsv(headers, rows) { return String.fromCharCode(55296); }",
                        "inputs":[[["Name"],[]]]}
            if mode=="strict":
                # An undeclared assignment throws in the original module.
                return {"job":job,"body":"export function serializeCsv(headers, rows) { undeclared = 1; return 'Name'; }",
                        "inputs":[[["Name"],[]]]}
            return {"job":job,"body":"export function serializeCsv(headers, rows) { return [headers,...rows].map(row => row.join(',')).join('\\r\\n'); }",
                    "inputs":[[["Name"],[]],[["N"],[["Ada"]]]]}
        try:
            result=run(pin,ready)
            expected={"error":"Output"} if mode in ("strict","encoding") else {"outputs":["Name","N\r\nAda"]}
            if interrupt or result!=expected:
                raise RuntimeError("Unexpected synthetic response")
        except Cancelled:
            if not interrupt:raise
        if not evidence or Path("/proc",str(evidence["pid"])).exists() or (HOME/"unclean").exists():
            raise RuntimeError("Unconfirmed cleanup")
        evidence.update(mode=mode,interrupt=interrupt,removed=True,seconds=round(time.monotonic()-start,2))
        results.append(evidence)
    if pin!=fingerprint():raise RuntimeError("Image changed")
    record={"pin":pin,"checks":results,"time":int(time.time())}
    tmp=HOME/"verified.tmp"
    tmp.write_text(json.dumps(record))
    tmp.replace(CERT)
    print(json.dumps(record))

if __name__=="__main__":
    main()
