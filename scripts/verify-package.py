
import io
import json
import pathlib
import re
import struct
import sys
import tarfile

pkg = pathlib.Path(sys.argv[1])
metadata = json.loads(pathlib.Path("package.json").read_text(encoding="utf-8"))
version = metadata["version"]
build = metadata.get("build")
assert pkg.name == f"BitwardenBackup_{version}_x86_64.qpkg" or (
    build and pkg.name == f"BitwardenBackup_{version}_Build_{build}_x86_64.qpkg"
)
package = pkg.read_bytes()
header = package[:20000].decode("utf-8", errors="replace")
script = int(re.search(r"^script_len=(\d+)$", header, re.M)[1])
control = int(re.search(r"^offset=\$\(/usr/bin/expr \$script_len \+ (\d+)\)", header, re.M)[1])
data = int(re.search(r"^offset=\$\(/usr/bin/expr \$offset \+ (\d+)\)", header, re.M)[1])
payload = package[script + control:script + control + data]

icons = [".qpkg_icon.gif", ".qpkg_icon_80.gif", ".qpkg_icon_gray.gif"]
required = [
    "BitwardenBackup.sh", "bin/node", *icons,
    "app/src/server.js", "app/src/notifications.js", "app/src/watchdog.js",
    "app/src/bitwarden.js", "app/src/kdbx.js", "app/src/archives.js",
    "app/src/targets.js", "app/src/schedule.js", "app/src/i18n.js", "app/src/folders.js", "app/public/index.html",
    "app/node_modules/@bitwarden/cli/build/bw.js",
    "app/node_modules/kdbxweb/dist/kdbxweb.js",
    "app/NODEJS-LICENSE", "app/BITWARDEN-GPL-LICENSE", "app/THIRD_PARTY_NOTICES.md",
]
with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as archive:
    members = {entry.name.removeprefix("./"): entry for entry in archive}
    assert all(members[name].size > 0 for name in required)
    assert members["bin/node"].mode & 0o111
    assert members["BitwardenBackup.sh"].mode & 0o111
    app_metadata = json.load(archive.extractfile(members["app/package.json"]))
    assert app_metadata["version"] == version
    assert app_metadata.get("build") == build
    service = archive.extractfile(members["BitwardenBackup.sh"]).read()
    assert b"Task_Info '/BitwardenBackup/api/qts-tasks?view=qts'" in service
    assert b"Task_Method GET" in service
    with archive.extractfile(members["bin/node"]) as node:
        elf = node.read(20)
        assert elf[:6] == b"\x7fELF\x02\x01" and elf[18:20] == b"\x3e\x00"
    for name in icons:
        # QDK stores PNG bytes under its legacy .gif filenames.
        with archive.extractfile(members[name]) as icon:
            prefix = icon.read(26)
        assert prefix[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR", f"Not a PNG: {name}"
        assert struct.unpack(">II", prefix[16:24]) == (256, 256), f"Wrong icon dimensions: {name}"
        assert prefix[24:26] == b"\x08\x06", f"Not an 8-bit RGBA icon: {name}"
print(f"QPKG {version} verifiziert ({len(required)} Pflichtdateien)")
