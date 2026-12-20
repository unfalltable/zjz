#!/usr/bin/python3
"""Pass provider settings to services (transient tmpfs by default, or --persist to root-only 0600 /etc/miova/*.env)."""
import base64
import getpass
import os
import pathlib
import re
import subprocess
import sys
import tempfile

targets = {
    "waffo": (["miova-web"], ["WAFFO_MERCHANT_ID", "WAFFO_API_KEY", "WAFFO_PRIVATE_KEY", "WAFFO_PUBLIC_KEY"]),
    "resend": (["miova-account", "miova-web", "miova-admin"], ["ACCOUNT_EMAIL_FROM", "RESEND_API_KEY"]),
}

USAGE = (
    "Run interactively as root:\n"
    "  miova-connect waffo | resend                 (RAM-only tmpfs; cleared on next restart)\n"
    "  miova-connect --persist waffo | resend       (saved as root-only 0600 /etc/miova/<name>.env; survives reboot)\n"
    "  miova-connect --clear waffo | resend         (remove persisted /etc/miova/<name>.env and restart)"
)


def restart_all(services):
    for service in services:
        subprocess.run(["systemctl", "restart", service], check=True)
        subprocess.run(["systemctl", "is-active", "--quiet", service], check=True)


def validate(name, value):
    if not re.fullmatch(r"[A-Za-z0-9@_./+~=:!%,-]{1,8192}", value):
        return False
    if name == "ACCOUNT_EMAIL_FROM":
        return bool(re.fullmatch(r"[^@]+@[^@]+\.[^@]+", value)) and not value.lower().endswith("@resend.dev")
    if name == "RESEND_API_KEY":
        return bool(re.fullmatch(r"re_[A-Za-z0-9_-]{12,}", value))
    if name in ("WAFFO_PRIVATE_KEY", "WAFFO_PUBLIC_KEY"):
        try:
            der = base64.b64decode(value, validate=True)
        except ValueError:
            return False
        args = ["openssl", "rsa", "-inform", "DER", "-noout", "-passin", "pass:"]
        if name == "WAFFO_PUBLIC_KEY":
            args.append("-pubin")
        return subprocess.run(args, input=der, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    return True


def parse_args(argv):
    args = argv[1:]
    mode = "tmpfs"
    if len(args) == 2 and args[0] in ("--persist", "--clear"):
        mode = args[0].lstrip("-")
        name = args[1]
    elif len(args) == 1:
        name = args[0]
    else:
        raise SystemExit(USAGE)
    if name not in targets:
        raise SystemExit(USAGE)
    return mode, name


def write_persisted(name, services, payload):
    etc_dir = pathlib.Path("/etc/miova")
    if not etc_dir.exists() or etc_dir.is_symlink() or etc_dir.stat().st_uid != 0:
        raise SystemExit("Unsafe /etc/miova directory.")
    target_path = etc_dir / f"{name}.env"
    if target_path.is_symlink():
        raise SystemExit("Refusing to overwrite symlink: " + str(target_path))
    os.umask(0o077)
    fd, temp_name = tempfile.mkstemp(dir=etc_dir, prefix=f".{name}.env.")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, target_path)
    except Exception:
        pathlib.Path(temp_name).unlink(missing_ok=True)
        raise
    restart_all(services)
    print(f"Persisted root-only 0600 {target_path} and restarted: {', '.join(services)}.")


def write_transient(name, services, payload):
    os.umask(0o077)
    root = pathlib.Path("/run/miova")
    root.mkdir(mode=0o700, exist_ok=True)
    if root.is_symlink() or root.stat().st_uid != 0 or root.stat().st_mode & 0o077:
        raise SystemExit("Unsafe runtime directory.")
    mount = subprocess.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", str(root)], text=True).strip()
    if mount != "tmpfs":
        raise SystemExit("Runtime storage is not tmpfs.")
    # The environment file exists only during service startup, on RAM-backed storage.
    with tempfile.NamedTemporaryFile(dir=root, mode="w", encoding="utf-8") as transient:
        transient.write(payload)
        transient.flush()
        path = root / f"{name}.env"
        os.link(transient.name, path)
        try:
            restart_all(services)
        finally:
            path.unlink(missing_ok=True)
    print(f"Services restarted ({', '.join(services)}). Verify provider access before accepting customer traffic.")


def main():
    if os.getuid() != 0:
        raise SystemExit(USAGE)
    mode, name = parse_args(sys.argv)
    services, fields = targets[name]

    if mode == "clear":
        target_path = pathlib.Path("/etc/miova") / f"{name}.env"
        if target_path.exists() and not target_path.is_symlink():
            target_path.unlink()
        restart_all(services)
        print(f"Removed persisted {target_path} and restarted: {', '.join(services)}.")
        return

    if not sys.stdin.isatty():
        raise SystemExit(USAGE)

    if mode == "persist":
        print("Values are hidden. Saving to root-only 0600 /etc/miova/" + name + ".env (survives restarts/reboots).")
    else:
        print("Values are hidden. Use one-line Base64 DER for RSA keys. Restarting the service clears these settings.")

    values = {"WAFFO_ENVIRONMENT": "PRODUCTION"} if name == "waffo" else {"ACCOUNT_EMAIL_PROVIDER": "resend"}
    for field in fields:
        value = getpass.getpass(field + ": ").strip()
        if not validate(field, value):
            raise SystemExit("Invalid format for " + field + ". Service unchanged.")
        values[field] = value
    payload = "".join(f"{key}={val}\n" for key, val in values.items())

    if mode == "persist":
        write_persisted(name, services, payload)
    else:
        write_transient(name, services, payload)


if __name__ == "__main__":
    main()
