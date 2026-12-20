#!/usr/bin/env python3
"""Set private console access directly on the host. Never persist the supplied password."""
import getpass, grp, hashlib, os, pathlib, secrets, subprocess, sys, tempfile
if os.getuid() != 0:
    raise SystemExit("Run as root.")
os.umask(0o077)
base = pathlib.Path("/etc/miova")
bootstrap = sys.argv[1:] == ["--bootstrap"] and not (base/"admin.auth").exists()
if bootstrap:
    password = secrets.token_urlsafe(48)
else:
    password = getpass.getpass("New admin password (16+ characters): ")
    if len(password) < 16 or len(password.encode()) > 120 or not password.isprintable() or password != getpass.getpass("Repeat: "):
        raise SystemExit("Invalid password or confirmation.")
digest = hashlib.sha256(password.encode()).hexdigest()
hashed = subprocess.run(["openssl", "passwd", "-6", "-stdin"], input=password+"\n", text=True,
                        stdout=subprocess.PIPE, check=True).stdout.strip()
if not hashed.startswith("$6$"):
    raise SystemExit("Could not hash password.")
def nginx_gid():
    for candidate in ("www", "www-data", "nginx"):
        try:
            return grp.getgrnam(candidate).gr_gid
        except KeyError:
            continue
    raise SystemExit("No nginx group (www, www-data, or nginx) found.")
def save(name, data, nginx=False):
    with tempfile.NamedTemporaryFile(mode="w",dir=base,delete=False) as dest:
        dest.write(data)
        if nginx:
            os.fchown(dest.fileno(),0,nginx_gid())
            os.fchmod(dest.fileno(),0o640)
    os.replace(dest.name,base/name)
save("admin.auth","MIOVA_ADMIN_USERNAME=admin\nMIOVA_ADMIN_PASSWORD_SHA256="+digest+"\n")
save("admin.htpasswd","admin:"+hashed+"\n",True)
if not bootstrap:
    subprocess.run(["systemctl","restart","miova-admin.service"],check=True)
    print("Private console user admin updated.")
