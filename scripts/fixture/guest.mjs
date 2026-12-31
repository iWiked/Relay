// Runs only in the disposable VM. The host compares the results.
import fs from "node:fs";
import vm from "node:vm";
import os from "node:os";
function send(data) {
  const b = Buffer.from(JSON.stringify(data) + "\n");
  for (let i = 0; i < b.length;) i += fs.writeSync(1, b, i, b.length - i);
}
const mounts = fs
  .readFileSync("/proc/mounts", "utf8")
  .trim()
  .split("\n")
  .map((line) => line.split(" ")[1]);
const proof = {
  cpus: os.cpus().length,
  ram: os.totalmem(),
  scratch: fs.statfsSync("/tmp").blocks * fs.statfsSync("/tmp").bsize,
  links: fs.readdirSync("/sys/class/net"),
  mounts,
  uid: process.getuid(),
  credentials: Object.keys(process.env).length,
  readonly: fs.statSync("/guest.mjs").mode & 0o222 ? false : true,
};
send({ ready: proof });
try {
  let encoded = "";
  const packet = Buffer.alloc(512);
  while (!encoded.endsWith("\n")) {
    const n = fs.readSync(0, packet, 0, packet.length, null);
    if (!n || encoded.length + n > 16384) throw Error();
    encoded += packet.toString("ascii", 0, n);
  }
  const { job, body, inputs } = JSON.parse(
    Buffer.from(encoded.trim(), "base64").toString(),
  );
  // The guest never receives the expected outputs or a Relay identifier.
  const outputs = [];
  for (const args of inputs) {
    const context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
    });
    // Parse and execute the exact stored module with ECMAScript strict semantics.
    const file = new vm.SourceTextModule(body, { context });
    await file.link(() => {
      throw new Error("Imports are unavailable");
    });
    await file.evaluate();
    context.serializeCsv = file.namespace.serializeCsv;
    const value = vm.runInContext(
      "serializeCsv(..." + JSON.stringify(args) + ")",
      context,
    );
    if (typeof value !== "string" || Buffer.byteLength(value) > 768)
      throw Error();
    outputs.push(value);
  }
  send({ job, outputs });
} catch {
  send({ error: "Invalid output" });
}
