"""Build small reproducible Lambda deployment archives without Docker or npm installation."""

from pathlib import Path
import hashlib, subprocess, tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[2]
output = root / "dist/aws"
output.mkdir(exist_ok=True, parents=True)


def bundle(name, files):
    with ZipFile(output / (name + ".zip"), "w") as z:
        for name, data in files.items():
            info = ZipInfo(name)
            info.compress_type = ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, data)


schema = "\n--> statement-breakpoint\n".join(
    p.read_text() for p in sorted((root / "application/drizzle").glob("*.sql"))
)
schema = schema.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ").replace(
    "CREATE INDEX ", "CREATE INDEX IF NOT EXISTS "
)
schema = schema.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "BIGSERIAL PRIMARY KEY")
# Use 64-bit epoch columns and counters in the PostgreSQL deployment.
schema = schema.replace(" INTEGER", " BIGINT")
runtime = root / "application/runtime"
lock_hash = hashlib.sha256((runtime / "package-lock.json").read_bytes()).hexdigest()
stamp = runtime / "node_modules/.studio-lock"
if not stamp.is_file() or stamp.read_text() != lock_hash:
    subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=runtime, check=True)
    stamp.write_text(lock_hash)
with tempfile.TemporaryDirectory() as temp:
    stage = Path(temp)
    for name in ["aws-entry.mjs", "aws-gateway.mjs", "db.mjs"]:
        (stage / name).write_bytes((root / "application/lambdas/web" / name).read_bytes())
    (stage / "worker.mjs").write_bytes((root / "dist/server/index.js").read_bytes())
    subprocess.run(["node", runtime / "bundle.mjs", stage], check=True)
    bundle(
        "web",
        {
            "aws-entry.js": (stage / "aws-entry.js").read_bytes(),
            "schema.sql": schema.encode(),
        },
    )
bundle("mail", {name: (root / "application/lambdas/mail" / name).read_bytes() for name in ["mailer.py", "invitations.py"]})
bundle("report", {"report.py": (root / "application/lambdas/report/report.py").read_bytes()})
