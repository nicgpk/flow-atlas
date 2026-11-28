"""Start two disposable, loopback-only application databases for the browser audit."""

import argparse
import base64
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import time
from urllib.error import URLError
from urllib.request import Request, urlopen


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def api(url, data=None, auth=None):
    headers = {"Content-Type": "application/json"}
    if auth:
        headers["Authorization"] = auth
    body = None if data is None else json.dumps(data).encode()
    with urlopen(Request(url, body, headers), timeout=5) as response:
        return json.load(response)


def wait_ready(url, process):
    for _ in range(120):
        if process.poll() is not None:
            raise RuntimeError("Fixture exited before it became ready. See the fixture log.")
        try:
            api(url)
            return
        except (URLError, TimeoutError):
            time.sleep(0.25)
    raise RuntimeError("Readiness timed out at " + url)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gitea", type=Path)
    parser.add_argument("pocketbase", type=Path)
    parser.add_argument("output", type=Path, help="a new, disposable directory")
    args = parser.parse_args()
    versions = {}
    for name, path, version in [("gitea", args.gitea, "28.4.0"), ("pocketbase", args.pocketbase, "0.40.6")]:
        banner = subprocess.check_output([str(path.resolve()), "--version"], text=True)
        if not re.search(r"\bversion " + re.escape(version) + r"\b", banner, re.IGNORECASE):
            raise RuntimeError(f"Expected {name} {version}.")
        versions[name] = version
    output = args.output.resolve()
    output.mkdir(parents=True)
    gdir, pdir = output / "forge", output / "records"
    gdir.mkdir()
    pdir.mkdir()
    port = free_port()
    gbase = f"http://127.0.0.1:{port}"
    git = shutil.which("git")
    if not git:
        raise RuntimeError("Git is required by Gitea.")
    env = os.environ.copy()
    if os.name == "nt":
        env["PATH"] = str(Path(git).resolve().parents[1] / "bin") + os.pathsep + env["PATH"]
    config = gdir / "app.ini"
    config.write_text(f"""APP_NAME = Flow Atlas Forge
RUN_MODE = prod
[server]
HTTP_ADDR = 127.0.0.1
HTTP_PORT = {port}
ROOT_URL = {gbase}/
DISABLE_SSH = true
OFFLINE_MODE = true
[database]
DB_TYPE = sqlite3
PATH = {(gdir / 'gitea.db').as_posix()}
[repository]
ROOT = {(gdir / 'repositories').as_posix()}
[security]
INSTALL_LOCK = true
SECRET_KEY = {secrets.token_hex(32)}
INTERNAL_TOKEN = {secrets.token_urlsafe(48)}
[service]
DISABLE_REGISTRATION = true
[picture]
DISABLE_GRAVATAR = true
ENABLE_FEDERATED_AVATAR = false
[actions]
ENABLED = false
[cron]
ENABLED = false
[log]
MODE = console
LEVEL = warn
""", encoding="utf-8")
    gcmd = [str(args.gitea.resolve()), "--work-path", str(gdir), "--config", str(config)]
    pcmd = [str(args.pocketbase.resolve())]
    pflags = ["--dir", str(pdir)]
    guser, puser = "flowreview", "review@example.invalid"
    gpass, ppass = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
    session = output / "session.json"
    children = []
    with (output / "fixtures.log").open("wb") as log:
        def setup(cmd):
            if subprocess.run(cmd, env=env, cwd=output, stdout=log, stderr=log).returncode:
                raise RuntimeError("Fixture setup failed. See fixtures.log.")

        def start(cmd):
            child = subprocess.Popen(cmd, env=env, cwd=output, stdout=log, stderr=log)
            children.append(child)
            return child

        try:
            setup(gcmd + ["migrate"])
            setup(gcmd + ["admin", "user", "create", "--username", guser, "--email", puser,
                          "--password", gpass, "--must-change-password=false"])
            wait_ready(gbase + "/api/v1/version", start(gcmd + ["web"]))
            pport = free_port()
            pbase = f"http://127.0.0.1:{pport}"
            setup(pcmd + ["superuser", "upsert", puser, ppass] + pflags)
            wait_ready(pbase + "/api/health", start(pcmd + ["serve", f"--http=127.0.0.1:{pport}"] + pflags))

            basic = "Basic " + base64.b64encode(f"{guser}:{gpass}".encode()).decode()
            repo = api(gbase + "/api/v1/user/repos",
                       {"name": "release-desk", "private": True, "auto_init": True}, basic)
            issues = gbase + f"/api/v1/repos/{repo['full_name']}/issues"
            issue = api(issues, {"title": "Review release notes", "body": "Confirm the release summary."}, basic)

            token = api(pbase + "/api/collections/_superusers/auth-with-password",
                        {"identity": puser, "password": ppass})["token"]
            collection = api(pbase + "/api/collections", {
                "name": "releases", "type": "base", "fields": [
                    {"name": "title", "type": "text", "required": True},
                    {"name": "stage", "type": "select", "required": True, "maxSelect": 1,
                     "values": ["draft", "review", "approved"]}]}, token)
            record = api(pbase + "/api/collections/releases/records",
                         {"title": "Release notes", "stage": "draft"}, token)
            details = {
                "versions": versions,
                "gitea": {"url": gbase, "user": guser, "password": gpass, "repo": repo["full_name"],
                          "issue": issue["number"]},
                "pocketbase": {"url": pbase, "user": puser, "password": ppass,
                               "collection": collection["id"], "record": record["id"]}}
            with session.open("x", encoding="utf-8") as stream:
                json.dump(details, stream)
            print("Local fixtures ready in " + str(output), flush=True)
            while not (output / "stop").exists():
                if any(p.poll() is not None for p in children):
                    raise RuntimeError("A fixture exited. See fixtures.log.")
                time.sleep(0.5)
        finally:
            session.unlink(missing_ok=True)
            for child in reversed(children):
                if child.poll() is None:
                    child.terminate()
                child.wait(timeout=10)


if __name__ == "__main__":
    main()
