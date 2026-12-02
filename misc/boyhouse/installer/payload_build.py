"""Stage the transport-v3 Windows client. Requires Python 3.11+, Pillow and Brotli.

Use the clean, configured Release checkout at NATIVE_REVISION below.
Build skyrim_platform, skyrim_platform_entry and SkyrimPlatformCEF there first.
No game installation is read. Defaults match the Boyhouse worktree layout.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

import brotli
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
REVISION = "7a6ff2626993dd6bbdb5bf28a7a0a01e8a5c662e"
NATIVE_REVISION = "7790c0f1c532cb5c2b19fb0a5c8d7ae2588097db"
CLIENT_REVISION = "5340320be9c9de0500277735db397cf2866e7474"
CLIENT_SHA = "5688bab310be0ec59a88fc102153e9db356b84648e462031f8959b3e6064a5f6"
OVERLAY_SHA = "855240e15d73823174865b4cd53e4dde9383531e5594d267a15744d732709665"
STATUS_SHA = "43a40bd9d9b472fcf7c0a89d0868a46a4504a546de5d026a8dcf1f8699a10f5f"
CEF_SHA = "13eeb7427acf6f7edecc1a4e6a16a42982f278c87e86bdb529826d110e4585ed"
NODE_SHA = "f22c87fa55e3c0e8b5626fd94c801ba7f1bf581e6fa555ce702c44e553d2d210"
NODE_LICENSE = "https://raw.githubusercontent.com/nodejs/node/v23.2.0/LICENSE"
BARLOW = "https://raw.githubusercontent.com/google/fonts/6cdf01867df0813c2390f90dff7dc66c87f14cf7/ofl/barlow/"
OVERLAY_FILES = {
    "Data/Platform/Plugins/skymp5-client.js",
    "Data/Platform/Distribution/RuntimeDependencies/SkyrimPlatformImpl.dll",
    "Data/SKSE/Plugins/MpClientPlugin.dll",
}
PLATFORM = Path("Data/Platform")
RUNTIME = PLATFORM / "Distribution/RuntimeDependencies"
LICENSES = PLATFORM / "Licenses"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require_hash(path, expected):
    if digest(path) != expected:
        raise ValueError(f"SHA-256 mismatch for {path}")
    return path


def get_pinned(url, cache, name, checksum):
    target = cache / name
    if not target.exists():
        with urlopen(url, timeout=45) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != checksum:
            raise ValueError(f"Download SHA-256 mismatch for {url}")
        target.write_bytes(data)
    return require_hash(target, checksum)


def make_spritefont(ttf, output):
    # DirectXTK's SpriteFont binary format. Use premultiplied RGBA and a '?'
    # fallback for characters outside the installer font's Latin repertoire.
    font = ImageFont.truetype(str(ttf), 36)
    codes = [*range(32, 127), *range(160, 384)]
    tile, columns = 56, 16
    width = tile * columns
    height = tile * ((len(codes) + columns - 1) // columns)
    atlas = Image.new("L", (width, height))
    draw = ImageDraw.Draw(atlas)
    glyphs = bytearray()
    for i, code in enumerate(codes):
        char = chr(code)
        left, top, right, bottom = font.getbbox(char)
        x, y = i % columns * tile + 1, i // columns * tile + 1
        w, h = max(1, right - left), max(1, bottom - top)
        if max(w, h) + 2 > tile:
            raise ValueError(f"Oversized glyph U+{code:04X}")
        draw.text((x - left, y - top), char, fill=255, font=font)
        glyphs.extend(struct.pack("<I4i3f", code, x, y, x+w, y+h, left, top, font.getlength(char) - w - left))
    pixels = Image.merge("RGBA", [atlas]*4).tobytes()
    with output.open("wb") as file:
        file.write(b"DXTKfont" + struct.pack("<I", len(codes)) + glyphs)
        file.write(struct.pack("<f6I", sum(font.getmetrics()), ord("?"), width, height, 28, width*4, height))
        file.write(pixels)


def cef_credits(cef, target):
    data = (cef / "Resources/resources.pak").read_bytes()
    version, count = struct.unpack_from("<I4xH", data)
    if version != 5:
        raise ValueError("Unknown CEF pack format")
    entries = list(struct.iter_unpack("<HI", data[12:12 + 6*(count+1)]))
    # IDR_ABOUT_UI_CREDITS_HTML in this distribution's cef_pack_resources.h.
    index = next(i for i, (key, _) in enumerate(entries) if key == 30951)
    packed = data[entries[index][1]:entries[index+1][1]]
    if packed[:2] != b"\x1e\x9b":
        raise ValueError("Unknown CEF credits encoding")
    credits = brotli.decompress(packed[8:])
    if len(credits) != int.from_bytes(packed[2:8], "little"):
        raise ValueError("Truncated CEF credits")
    target.write_bytes(credits)


def stage(dest, source, build_repo, cache):
    def copy(src, relative):
        target = dest / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, target)
        return target

    revision = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip()
    if revision != NATIVE_REVISION or subprocess.call(["git", "-C", str(source), "diff", "--quiet", "HEAD"]):
        raise ValueError(f"Release source must be clean and checked out at {NATIVE_REVISION}")
    vroot = build_repo / "build/vcpkg_installed"
    require_hash(vroot / "vcpkg/status", STATUS_SHA)
    triplet = vroot / "x64-windows-sp"
    cef = triplet / "share/cef-prebuilt"
    cef_bin = ["chrome_elf.dll", "d3dcompiler_47.dll", "libcef.dll", "libEGL.dll", "libGLESv2.dll",
               "snapshot_blob.bin", "v8_context_snapshot.bin"]
    cef_files = {cef / "Release" / name: RUNTIME / name for name in cef_bin}
    cef_files[cef / "Resources/icudtl.dat"] = RUNTIME / "icudtl.dat"
    for pak in [*(cef / "Resources").glob("*.pak"), *(cef / "Resources/locales").glob("*.pak")]:
        cef_files[pak] = PLATFORM / "Distribution/CEF" / pak.relative_to(cef / "Resources")
    fingerprint = hashlib.sha256()
    for path in sorted(cef_files):
        fingerprint.update(f"{path.relative_to(cef).as_posix()} {digest(path)}\n".encode())
    if fingerprint.hexdigest() != CEF_SHA:
        raise ValueError("CEF distribution does not match the pinned release")
    for path, relative in cef_files.items():
        copy(path, relative)
    copy(require_hash(triplet / "bin/node-embedder-api-prebuilt/libnode.dll", NODE_SHA), RUNTIME / "libnode.dll")

    bundle = build_repo / "artifacts/client-builds" / REVISION[:7]
    archive = require_hash(bundle / f"boyhouse-client-overlay-{REVISION[:7]}.zip", OVERLAY_SHA)
    with ZipFile(archive) as zipped:
        if set(zipped.namelist()) != OVERLAY_FILES:
            raise ValueError("Unexpected overlay archive contents")
        for name in OVERLAY_FILES:
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with zipped.open(name) as src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst)
    native = source / "build/skyrim-platform/_platform_se/bin/Release"
    copy(require_hash(native / "SkyrimPlatformImpl.dll", "c6d5254849375110d16f4f6c7e09135ad0cef6a9faac337dd52591e0a6af8be9"),
         RUNTIME / "SkyrimPlatformImpl.dll")
    js = PLATFORM / "Plugins/skymp5-client.js"
    copy(require_hash(ROOT / "build/dist/client" / js, CLIENT_SHA), js)
    copy(native / "SkyrimPlatform.dll", "Data/SKSE/Plugins/SkyrimPlatform.dll")
    copy(native / "SkyrimPlatformCEF.exe.hidden", RUNTIME / "SkyrimPlatformCEF.exe.hidden")
    copy(require_hash(source / "client-deps/common/Data/Scripts/MpClientPlugin.pex",
                      "76f9d52dd588185a7b951b22e6e2bcadbd8dd7af2acb2b8ec2dd01bcdc7531d8"),
         "Data/Scripts/MpClientPlugin.pex")
    copy(require_hash(build_repo / "build/client-runtime/verified-scripts-v2/pex/TESModPlatform.pex",
                      "5cf6193b70274b0e552fe75af10fdd17320832d1b13dbbc183aea4bb45efd7f5"),
         "Data/Scripts/TESModPlatform.pex")
    copy(HERE / "index.html", PLATFORM / "UI/index.html")
    copy(HERE / "boyhouse-ui.js", PLATFORM / "Plugins/boyhouse-ui.js")

    font = get_pinned(BARLOW + "Barlow-Regular.ttf", cache, "Barlow-Regular.ttf",
                      "95aa02c7c43096e0dd44d787ba6216864a67157e402adab59b35572e0c1577ea")
    font_dir = dest / PLATFORM / "Fonts"
    font_dir.mkdir(parents=True)
    make_spritefont(font, font_dir / "Tavern.spritefont")

    # Include all notices from the static-library triplet, including notices
    # installed outside the normal share/<port>/copyright layout.
    for notice in sorted((triplet / "share").glob("*/copyright")):
        copy(notice, LICENSES / "vcpkg" / (notice.parent.name + ".txt"))
    for notice in (triplet / "share/licenses").rglob("*"):
        if notice.is_file():
            copy(notice, LICENSES / "vcpkg" / notice.relative_to(triplet / "share/licenses"))
    for project in ["skyrim-platform", "skymp5-client", "skymp5-scripts", "skymp5-server", "viet", "libespm", "savefile", "papyrus-vm"]:
        copy(source / project / "LICENSE", LICENSES / (project + ".txt"))
    for name in ["TERMS.md", "THIRD_PARTY_LICENSES"]:
        copy(source / name, LICENSES / name)
    copy(source / "skymp5-client/node_modules/eventemitter3/LICENSE", LICENSES / "eventemitter3.txt")
    copy(get_pinned(NODE_LICENSE, cache, "Node-23.2.0-LICENSE.txt",
                    "f0cb1ad806ba5d681f378a8cc2e539fe4b54839290eda3c814ec8994af2b8422"),
         LICENSES / "node-23.2.0.txt")
    copy(get_pinned(BARLOW + "OFL.txt", cache, "Barlow-OFL.txt",
                    "186d750eb496a4c17a76385f82be6aea2ac1cf2de074a811d63786cf374ea73f"),
         LICENSES / "Barlow-OFL.txt")
    cef_credits(cef, dest / LICENSES / "Chromium-credits.html")
    copy(HERE / "CLIENT-NOTICES.txt", LICENSES / "CLIENT-NOTICES.txt")


def inventory(root):
    return [{"path": f.relative_to(root).as_posix(), "bytes": f.stat().st_size, "sha256": digest(f)}
            for f in sorted(root.rglob("*")) if f.is_file()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "skymp-client-quest-release")
    parser.add_argument("--build-repo", type=Path, default=ROOT.parent / "skymp-boyhouse")
    parser.add_argument("--output", type=Path, help="Parent of payload/ and runtime-files.json")
    args = parser.parse_args()
    out = (args.output or args.build_repo / "artifacts/friend-installer").resolve()
    out.mkdir(parents=True, exist_ok=True)
    cache = out / "runtime-input-cache"
    cache.mkdir(exist_ok=True)
    payload = out / "payload"
    with tempfile.TemporaryDirectory(dir=out, prefix="runtime-build-") as tmp:
        staging = Path(tmp) / "payload"
        stage(staging, args.source.resolve(), args.build_repo.resolve(), cache)
        files = inventory(staging)
        if payload.exists():
            if files != inventory(payload):
                raise ValueError("Existing payload differs. Build into a new --output directory.")
        else:
            staging.rename(payload)
        manifest = Path(tmp) / "runtime-files.json"
        manifest.write_text(json.dumps({"sourceRevision": REVISION, "nativeRevision": NATIVE_REVISION, "clientRevision": CLIENT_REVISION, "files": files}, indent=2) + "\n", encoding="utf-8")
        manifest.replace(out / manifest.name)
    print(f"Verified {len(files)} client files at {payload}")


if __name__ == "__main__":
    main()
