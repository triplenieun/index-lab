"""Pull tested application code from one public repository into an existing OCI deployment."""
from contextlib import closing
import ipaddress
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
from urllib.request import Request, urlopen

STATE = Path("/var/lib/index-lab")
SERVICES = ("api", "web")
WORKFLOW = ".github/workflows/ci.yml"
REVISION = "org.opencontainers.image.revision"


def github(repo, path=""):
    req = Request(f"https://api.github.com/repos/{repo}{path}",
                  headers={"User-Agent": "index-lab-deploy", "Accept": "application/vnd.github+json"})
    with urlopen(req, timeout=20) as response:
        return json.load(response)


def configure(repo):
    if not re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII) or repo.split("/")[1] in (".", ".."):
        raise ValueError("Expected owner/repository")
    meta = github(repo)
    if (meta["full_name"] != repo or meta["private"] or meta["archived"]
            or meta["default_branch"] != "main"):
        raise ValueError("Check repository name, visibility and default branch")
    if not Path(".env").is_file() or not Path("compose.yaml").is_file():
        raise ValueError("Run from the configured deployment directory")
    ipaddress.IPv4Address((STATE / "public-ip").read_text().strip())
    settings = {"repo": repo, "repo_id": meta["id"], "owner_id": meta["owner"]["id"],
                "directory": str(Path.cwd())}
    tmp = STATE / "source.json.tmp"
    tmp.write_text(json.dumps(settings))
    tmp.replace(STATE / "source.json")
    print("Bound deployment to", repo, meta["id"])


def eligible(settings, run):
    if not run or run.get("event") != "push" or run.get("head_branch") != "main":
        return False
    for key in ("repository", "head_repository"):
        repo = run.get(key) or {}
        if (repo.get("id") != settings["repo_id"] or repo.get("full_name") != settings["repo"]
                or repo.get("owner", {}).get("id") != settings["owner_id"]):
            return False
    return (run.get("status") == "completed" and run.get("conclusion") == "success"
            and run.get("path") == WORKFLOW and bool(re.fullmatch("[0-9a-f]{40}", run.get("head_sha", ""))))


def capture(*args):
    return subprocess.check_output(args, text=True, timeout=90).strip()


def execute(*args):
    subprocess.run(args, check=True, timeout=900)


def current_head(url):
    return capture("git", "ls-remote", "--exit-code", url, "refs/heads/main").split()[0]


def stage(url, sha, folder):
    # A fresh clone never touches the operator's checkout or its .env.
    checkout = folder / "source"
    execute("git", "clone", "-q", "--no-tags", "--depth=1", "--single-branch",
            "--branch", "main", url, str(checkout))
    if capture("git", "-C", str(checkout), "rev-parse", "HEAD") != sha:
        raise RuntimeError("Branch changed during checkout")
    if any(p.is_symlink() for p in checkout.rglob("*")):
        raise RuntimeError("Release contains a symbolic link")
    if (checkout / "compose.yaml").read_bytes() != Path("compose.yaml").read_bytes():
        raise RuntimeError("Review and install the Compose changes on the host before deploying")
    # Build only isolated app contexts. No sudo scripts, Compose files or mounts from the checkout.
    for app, service in zip(("backend", "frontend"), SERVICES):
        execute("docker", "build", "--quiet", "--label", f"{REVISION}={sha}",
                "-t", f"index-lab-{service}:candidate", str(checkout / app))


def database_path():
    root = Path(capture("docker", "volume", "inspect", "--format", "{{.Mountpoint}}", "index-lab_history"))
    return root / "index-lab.sqlite"


def idle(path, backup=None):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        if db.execute("SELECT 1 FROM runs WHERE status IN ('RUNNING','QUEUED') LIMIT 1").fetchone():
            return False
        if backup:
            tmp = backup.with_suffix(".tmp")
            with closing(sqlite3.connect(tmp)) as dst:
                db.backup(dst)
                if dst.execute("PRAGMA quick_check").fetchone() != ("ok",):
                    raise RuntimeError("History backup check failed")
            tmp.replace(backup)
    return True


def container(service):
    return capture("docker", "compose", "ps", "-q", service)


def active_images():
    return {s: capture("docker", "inspect", "--format", "{{.Image}}", container(s)) for s in SERVICES}


def verify():
    ip = str(ipaddress.IPv4Address((STATE / "public-ip").read_text().strip()))
    for path, marker in (("index-lab/api/health", '"UP"'), ("index-lab/", 'id="root"'), ("portfolio/", "")):
        body = capture("curl", "--noproxy", "*", "-fsS", "--retry", "5", "--retry-all-errors",
                       "--retry-delay", "2", "--max-time", "10", "--connect-to", f"{ip}::127.0.0.1:",
                       f"https://{ip}/{path}", "-w", "\n%{http_code}")
        if not body.endswith("\n200") or marker not in body:
            raise RuntimeError("HTTPS check failed for " + path)


def activate(images):
    for service, image in images.items():
        execute("docker", "tag", image, f"index-lab-{service}:latest")
    execute("docker", "compose", "up", "-d", "--no-build", "--pull", "never",
            "--wait", "--wait-timeout", "180", *SERVICES)
    verify()


def switch(sha, previous):
    try:
        activate({s: f"index-lab-{s}:candidate" for s in SERVICES})
        for service in SERVICES:
            label = capture("docker", "inspect", "--format",
                            '{{index .Config.Labels "' + REVISION + '"}}', container(service))
            if label != sha:
                raise RuntimeError("Running revision mismatch")
    except Exception:
        print("Activation failed. Restoring previous application images.", file=sys.stderr)
        activate(previous)
        raise


def deploy(settings):
    os.chdir(settings["directory"])
    repo = settings["repo"]
    runs = github(repo, "/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=1")["workflow_runs"]
    if not runs or not eligible(settings, runs[0]):
        print("Waiting for successful main push checks.")
        return
    sha = runs[0]["head_sha"]
    deployed = STATE / "current"
    failed = STATE / "failed"
    if any(p.is_file() and p.read_text().strip() == sha for p in (deployed, failed)):
        return
    url = f"https://github.com/{repo}.git"
    if current_head(url) != sha:
        return
    db = database_path()
    if not idle(db):
        print("A benchmark is active. Deferring deployment.")
        return
    print("Preparing", sha, flush=True)
    execute("docker", "compose", "config", "-q")
    with tempfile.TemporaryDirectory(dir=STATE) as temp:
        stage(url, sha, Path(temp))
    previous = active_images()
    for service, image in previous.items():
        execute("docker", "tag", image, f"index-lab-{service}:previous")
    if current_head(url) != sha or not idle(db, STATE / "before-update.sqlite"):
        print("Branch changed or a benchmark started. Deferring deployment.")
        return
    # Do not repeatedly restart a failing release. A new commit can still be deployed.
    failed.write_text(sha + "\n")
    switch(sha, previous)
    failed.replace(deployed)
    print("Deployed", sha)


if __name__ == "__main__":
    import fcntl
    os.umask(0o077)
    with (STATE / "deploy.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Another deployment is running")
        if len(sys.argv) == 3 and sys.argv[1] == "--configure":
            configure(sys.argv[2])
        elif len(sys.argv) == 1:
            deploy(json.loads((STATE / "source.json").read_text()))
        else:
            sys.exit("Usage: auto_deploy.py [--configure OWNER/REPO]")
