#!/usr/bin/python3
"""Pass provider settings to a service once. No secret goes to argv, logs or persistent storage."""
import base64
import getpass
import os
import pathlib
import re
import subprocess
import sys
import tempfile

targets = {
    "waffo": ("miova-web", ["WAFFO_MERCHANT_ID", "WAFFO_API_KEY", "WAFFO_PRIVATE_KEY", "WAFFO_PUBLIC_KEY"]),
    "resend": ("miova-account", ["ACCOUNT_EMAIL_FROM", "RESEND_API_KEY"]),
}
def restart(service):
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

def main():
    if os.getuid() != 0 or len(sys.argv) != 2 or sys.argv[1] not in targets or not sys.stdin.isatty():
        raise SystemExit("Run interactively as root: miova-connect waffo | miova-connect resend")
    name = sys.argv[1]
    service, fields = targets[name]
    print("Values are hidden. Use one-line Base64 DER for RSA keys. Restarting the service clears these settings.")
    values = {"WAFFO_ENVIRONMENT": "PRODUCTION"} if name == "waffo" else {"ACCOUNT_EMAIL_PROVIDER": "resend"}
    for field in fields:
        value = getpass.getpass(field + ": ").strip()
        if not validate(field, value):
            raise SystemExit("Invalid format for " + field + ". Service unchanged.")
        values[field] = value
    os.umask(0o077)
    root = pathlib.Path("/run/miova")
    root.mkdir(mode=0o700, exist_ok=True)
    if root.is_symlink() or root.stat().st_uid != 0 or root.stat().st_mode & 0o077:
        raise SystemExit("Unsafe runtime directory.")
    mount = subprocess.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", str(root)], text=True).strip()
    if mount != "tmpfs":
        raise SystemExit("Runtime storage is not tmpfs.")
    # The environment file exists only during service startup, on RAM-backed storage.
    with tempfile.NamedTemporaryFile(dir=root, mode="w") as transient:
        transient.write("".join(key + "=" + val + "\n" for key, val in values.items()))
        transient.flush()
        path = root / (name + ".env")
        os.link(transient.name, path)
        try:
            restart(service)
        finally:
            path.unlink(missing_ok=True)
    print("Service restarted. Verify provider access before accepting customer traffic.")

if __name__ == "__main__":
    main()
