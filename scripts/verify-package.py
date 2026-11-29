
import io
import json
import pathlib
import re
import sys
import tarfile

pkg = pathlib.Path(sys.argv[1])
version = json.loads(pathlib.Path("package.json").read_text(encoding="utf-8"))["version"]
assert pkg.name == f"BitwardenBackup_{version}_x86_64.qpkg"
package = pkg.read_bytes()
header = package[:20000].decode("utf-8", errors="replace")
script = int(re.search(r"^script_len=(\d+)$", header, re.M)[1])
control = int(re.search(r"^offset=\$\(/usr/bin/expr \$script_len \+ (\d+)\)", header, re.M)[1])
data = int(re.search(r"^offset=\$\(/usr/bin/expr \$offset \+ (\d+)\)", header, re.M)[1])
payload = package[script + control:script + control + data]

required = [
    "BitwardenBackup.sh", "bin/node", ".qpkg_icon.gif",
    "app/src/server.js", "app/src/watchdog.js", "app/src/auth.js",
    "app/src/bitwarden.js", "app/src/kdbx.js", "app/src/archives.js",
    "app/src/targets.js", "app/src/schedule.js", "app/src/i18n.js", "app/public/index.html",
    "app/node_modules/@bitwarden/cli/build/bw.js",
    "app/node_modules/kdbxweb/dist/kdbxweb.js",
    "app/NODEJS-LICENSE", "app/BITWARDEN-GPL-LICENSE", "app/THIRD_PARTY_NOTICES.md",
]
with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as archive:
    members = {entry.name.removeprefix("./"): entry for entry in archive}
    assert all(members[name].size > 0 for name in required)
    assert members["bin/node"].mode & 0o111
    assert members["BitwardenBackup.sh"].mode & 0o111
    assert json.load(archive.extractfile(members["app/package.json"]))["version"] == version
    with archive.extractfile(members["bin/node"]) as node:
        elf = node.read(20)
        assert elf[:6] == b"\x7fELF\x02\x01" and elf[18:20] == b"\x3e\x00"
print(f"QPKG {version} verifiziert ({len(required)} Pflichtdateien)")
