"""Make a reproducible handoff archive containing editable source, artwork, and deployment files."""

from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

root = Path(__file__).resolve().parents[2]
out = root / "dist" / "studio-source.zip"
out.parent.mkdir(exist_ok=True)

# Ensure hosting configuration exists.
hosting = root / ".openai" / "hosting.json"
hosting.parent.mkdir(parents=True, exist_ok=True)

if not hosting.exists():
    hosting.write_text('{"d1":"DB","r2":null}\n')

# Explicit release manifest keeps local state, credentials,
# plans and developer-only configuration out of the public download.
manifest = Path(__file__).with_name("release-files.txt")

files = [
    root / name
    for name in manifest.read_text().splitlines()
    if name and not name.startswith("#")
]

# Report exactly which files are missing.
missing = [file for file in files if not file.is_file()]

if missing:
    raise SystemExit(
        "Missing release files:\n"
        + "\n".join(str(file.relative_to(root)) for file in missing)
    )

with ZipFile(out, "w") as archive:

    def add(name, data):
        entry = ZipInfo("Liz-Open-Studio/" + name)
        entry.compress_type = (
            ZIP_STORED
            if name.endswith((".webp", ".jpg", ".png", ".ico", ".woff2"))
            else ZIP_DEFLATED
        )
        entry.external_attr = (
            0o100755 if name.endswith(".sh") else 0o100644
        ) << 16
        archive.writestr(entry, data)

    for path in sorted(files):
        add(path.relative_to(root).as_posix(), path.read_bytes())

    if hosting not in files:
        add(".openai/hosting.json", hosting.read_bytes())