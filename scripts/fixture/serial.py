"""Opt-in serial profile. Keep the original, pinned PC controller intact."""
import hashlib
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import runner


def main():
    # Reuse the PC controller's guest checks, cleanup latch and exclusive lock.
    # Bind both the profile code and its resolved QEMU configuration to the pin.
    original = runner.fingerprint

    def fingerprint():
        digest = hashlib.sha256(bytes.fromhex(original()))
        digest.update(Path(__file__).read_bytes())
        return digest.hexdigest()

    # This diskless guest needs only the legacy serial port. Do not probe
    # peripheral buses or power management tables during Linux startup.
    cmdline = runner.ARGS.index("-append") + 1
    runner.ARGS[cmdline] += " pci=off acpi=off"
    runner.CERT = runner.HOME / "verified-serial.json"
    runner.fingerprint = fingerprint
    if sys.argv[1:] == ["--verify"]:
        # Import after configuration so the verifier uses the profile pin and certificate.
        import verify

        verify.main()
    else:
        runner.main()


if __name__ == "__main__":
    main()
