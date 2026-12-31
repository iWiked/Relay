# Offline CSV runner

The operator controls one optional runner for this Relay server. Leave `RELAY_FIXTURE_IMAGE` unset to disable it. Project owners must separately opt in before they create a draft. See the [review flow](phase-4.1-usage.md#test-a-pending-draft).

## Local setup

The tested platform is Ubuntu 24.04 x86-64 under WSL 2, distribution name `Ubuntu`, with Relay on Windows. The same scripts target Linux. Use a trusted, unprivileged operator account, a trusted checkout, Python 3.12, GCC with static libc, GNU cpio and a trusted Node binary at `/usr/bin/node`. Guest dependencies are assembled once on the host. The guest has no installation step.

The following commands run in Ubuntu from the Relay root. Use a fresh private directory. Review the package versions from signed Ubuntu repositories first. This example matches the tested kernel. If it is unavailable, review a supported kernel and change the fixed path in [runner.py](../scripts/fixture/runner.py) before rebuilding. Never bypass package verification.

```bash
set -eu
base="$HOME/.local/share/relay-fixture-415"
mkdir -p -m 700 "$base"
(
  cd "$base"
  apt-get -s --no-install-recommends install qemu-system-x86 | awk '/^Inst / {print $2}' > packages
  apt-get download linux-image-6.8.0-155-generic qemu-system-x86 qemu-system-common qemu-system-data seabios $(cat packages)
  for package in *.deb; do dpkg-deb -x "$package" runtime; done
)
python3 -B scripts/fixture/build.py
python3 -B scripts/fixture/verify.py
```

Inspect all four checks printed by the verifier. Only after they succeed, set `RELAY_FIXTURE_IMAGE` to the resulting 64-character pin in the environment of the Relay server and start it from the repository root. The local artifact and evidence stay outside Git. Rebuild and reverify after updating the guest, kernel, QEMU, libraries or controller. Never use a pin copied from another host. The controller and local OS are trusted. Restrict write access to both the checkout and the operator directory.

## Boundaries and recovery

- Relay checks the pin at startup. The controller checks it again before each boot. The fingerprint includes the diskless initramfs, kernel, firmware, emulator, packaged modules, harness sources and launch arguments. It assumes the host OS and installed libraries are trusted.
- QEMU uses software emulation, a fixed boot command, one virtual CPU pinned to one host CPU, 1 GiB RAM and no disk, network device, clipboard, shared directory, monitor or graphical display. The read-only guest harness runs as UID 65534 with an empty environment. It receives an opaque ID, the file body and fixed inputs over serial only after the guest's startup checks. The guest JavaScript context is an extra restriction inside the VM. The VM provides isolation.
- The guest has 32 MiB of volatile scratch. The controller bounds serial input and output and terminates the process after 30 seconds of tests within a 90-second overall budget. A report is capped at 8 KiB. Relay compares only the four returned strings and never uses a guest verdict. An invalid or compromised guest cannot authorize any follow-up action.
- The controller holds an exclusive lock, leaves an `unclean` marker until the emulator is reaped and requests termination on controller death. A missing cleanup receipt or isolation failure disables new tests. A server restart records unfinished attempts as **Interrupted**. Requests never replay automatically.
- To recover, stop Relay and confirm that the controller and its guest have terminated. If they cannot be accounted for, keep testing disabled. Inspect any `unclean` marker and remove it only after independently verifying teardown. Run the verifier again, inspect the evidence, then restart with the new verified pin. The database lock requires verification newer than the recorded incident. A crash discovered during startup requires verification after that startup.

## Verification record

On the development host, Ubuntu 24.04 under WSL used QEMU 8.2.2 with a 6.8.0-155 guest kernel. The operator check observed one CPU, 1,007,140,864 bytes of guest-visible memory, a 33,554,432-byte scratch volume, only loopback and only the root, proc, sys and temporary mounts. The harness reported zero environment entries, read-only source and UID 65534. The controller confirmed process removal after normal completion, rejection of an undeclared assignment under strict module semantics, invalid Unicode output and interruption. A separate synthetic Relay API run passed all four cases and left the decision pending. A running synthetic loop was cancelled and reaped. CI uses a simulated adapter. Each target machine must produce its own `verified.json` evidence.
