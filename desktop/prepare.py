"""Prepare the pinned Windows x64 runtime for a source build."""
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "vendor"
LOCK = json.loads((ROOT / "docs/runtime.lock.json").read_text(encoding="utf8"))


def archive(item):
    path = VENDOR / "downloads" / item["filename"]
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file():
        data = path.read_bytes()
    else:
        if not item["url"].startswith("https://"):
            raise ValueError("HTTPS download required")
        print("Fetching", path.name, flush=True)
        with urllib.request.urlopen(item["url"], timeout=120) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != item["sha256"]:
        raise RuntimeError(f"Checksum mismatch for {path.name}")
    if not path.exists():
        path.write_bytes(data)
    return data


def write_verified(target, data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise RuntimeError(f"Unexpected binary for {target.name}")
    if target.exists() and target.read_bytes() != data:
        raise RuntimeError(f"Move the existing {target} aside before preparing this version.")
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        target.write_bytes(data)


def main():
    VENDOR.mkdir(exist_ok=True)
    runtime = VENDOR / "python"
    with tempfile.TemporaryDirectory(dir=VENDOR) as tmp:
        staging = Path(tmp) / "python"
        for item in [LOCK["python"], *LOCK["wheels"]]:
            dest = staging / "Lib/site-packages" if item["filename"].endswith(".whl") else staging
            with zipfile.ZipFile(io.BytesIO(archive(item))) as package:
                package.extractall(dest)
        (staging / "python313._pth").write_bytes(b"python313.zip\n.\nLib/site-packages\n")
        if runtime.exists():
            for src in staging.rglob("*"):
                if src.is_file():
                    old = runtime / src.relative_to(staging)
                    if not old.is_file() or old.read_bytes() != src.read_bytes():
                        raise RuntimeError(f"Existing runtime differs at {old}. Use a clean vendor directory.")
        else:
            staging.rename(runtime)
    for item in LOCK["workbooks"]:
        write_verified(ROOT / "desktop/wheels" / item["filename"], archive(item), item["sha256"])
    with tarfile.open(fileobj=io.BytesIO(archive(LOCK["esbuild"])), mode="r:gz") as package:
        exe = package.extractfile("package/esbuild.exe").read()
    write_verified(VENDOR / "esbuild.exe", exe, LOCK["esbuild"]["exe_sha256"])
    print("Windows x64 build inputs ready.")


if __name__ == "__main__":
    main()
