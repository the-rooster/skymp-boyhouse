"""Build the friend-facing Windows installer from the staged redistributable client."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
import zipfile


HERE = Path(__file__).resolve().parent
SETUP_NAME = "Boyhouse-Skyrim-Setup.exe"
TOOLS = ("Install-Profile.ps1", "Launch-Profile.ps1", "Profile-Settings.ps1", "Stage-Prerequisites.ps1",
         "Install-DirectX.ps1", "Server-Window.ps1", "Expand-SetupArchive.ps1", "vanilla-files.json")
EXTRACTOR_URL = "https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe"
EXTRACTOR_SHA256 = "e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc"


def build(payload, output, compiler, address_archive):
    address_bytes = address_archive.read_bytes()
    if hashlib.sha256(address_bytes).hexdigest() != "be0c7c07fb63fd1c1403690d4797c7a8fdf8799118acceb605f285d7b0ee055f":
        raise ValueError("Expected the original Address Library v13 archive for Skyrim 1.7.104")
    # Bundle the LZMA SDK's standalone 7z decoder so setup does not depend on
    # the archive codecs available in a particular Windows build.
    with urlopen(EXTRACTOR_URL, timeout=60) as response:
        extractor = response.read()
    if hashlib.sha256(extractor).hexdigest() != EXTRACTOR_SHA256:
        raise ValueError("Unexpected 7zr.exe digest for the pinned LZMA SDK release")
    manifest = json.loads((payload.parent / "runtime-files.json").read_text(encoding="utf-8-sig"))
    expected = {entry["path"]: entry for entry in manifest["files"]}
    actual = {p.relative_to(payload).as_posix() for p in payload.rglob("*") if p.is_file()}
    if any(name.casefold() == "data/platform/distribution/password" for name in actual):
        raise ValueError("A server password must never be bundled in the installer")
    if len(expected) != len(manifest["files"]) or actual != set(expected):
        raise ValueError("The staged runtime differs from the packaging manifest")
    for required in ("Data/SKSE/Plugins/SkyrimPlatform.dll", "Data/SKSE/Plugins/MpClientPlugin.dll",
                     "Data/Platform/Plugins/skymp5-client.js", "Data/Platform/UI/index.html",
                     "Data/Platform/Distribution/RuntimeDependencies/SkyrimPlatformImpl.dll"):
        if not (payload / required).is_file():
            raise ValueError(f"Missing required multiplayer component {required}")
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output, prefix="build-") as tmp:
        intermediate = Path(tmp)
        with zipfile.ZipFile(intermediate / "client.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for path in sorted(payload.rglob("*")):
                if path.is_symlink() or path.resolve() != path:
                    raise ValueError(f"Payload must contain regular files: {path}")
                if path.is_file():
                    name = path.relative_to(payload).as_posix()
                    with path.open("rb") as stream:
                        if hashlib.file_digest(stream, "sha256").hexdigest() != expected[name]["sha256"] or path.stat().st_size != expected[name]["bytes"]:
                            raise ValueError(f"Runtime file verification failed: {name}")
                    archive.write(path, "payload/" + name)
            for name in TOOLS:
                archive.write(HERE / name, "tools/" + name)
            archive.writestr("tools/7zr.exe", extractor)
            archive.writestr("tools/address-library-v13.zip", address_bytes, compress_type=zipfile.ZIP_STORED)
            archive.write(HERE / "Address-Library-NOTICE.txt", "payload/Data/Platform/Licenses/Address-Library-NOTICE.txt")
        subprocess.run([str(compiler), "/Qp", f"/DBundleDir={intermediate}", f"/DOutputPath={intermediate}",
                        str(HERE / "Boyhouse.iss")], check=True)
        installer = intermediate / SETUP_NAME
        with installer.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        os.replace(installer, output / SETUP_NAME)
        (output / "SHA256SUMS.txt").write_text(f"{digest}  {SETUP_NAME}\n", encoding="ascii")
        print(f"{output / SETUP_NAME}\nSHA-256 {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--payload", type=Path, required=True)
    parser.add_argument("--address-archive", type=Path, required=True, help="Original Address Library All in One v13 ZIP")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--compiler", type=Path, default=Path(shutil.which("ISCC.exe") or
                        Path(os.environ["LOCALAPPDATA"]) / "Programs/Inno Setup 6/ISCC.exe"))
    args = parser.parse_args()
    build(args.payload.resolve(), args.output.resolve(), args.compiler.resolve(), args.address_archive)
