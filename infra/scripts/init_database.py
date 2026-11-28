"""Run the non-public bootstrap invocation and check the Lambda result, including FunctionError."""

import json, os, subprocess, tempfile, time


def main():
    with tempfile.TemporaryDirectory() as folder:
        output = folder + "/reply.json"
        for i in range(5):
            p = subprocess.run(
                [
                    "aws",
                    "--region",
                    os.environ["AWS_REGION"],
                    "lambda",
                    "invoke",
                    "--function-name",
                    os.environ["STUDIO_FUNCTION"],
                    "--cli-binary-format",
                    "raw-in-base64-out",
                    "--payload",
                    '{"operation":"initialize"}',
                    "--cli-read-timeout",
                    "120",
                    "--output",
                    "json",
                    output,
                ],
                capture_output=True,
                text=True,
            )
            if p.returncode == 0 and not json.loads(p.stdout).get("FunctionError"):
                with open(output) as f:
                    result = json.load(f)
                if "seeded" not in result:
                    raise SystemExit("Unexpected bootstrap response")
                print("Schema ready.", result)
                return
            if i == 4:
                detail = p.stderr if p.returncode else open(output).read()
                raise SystemExit("Database initialization failed: " + detail[:900])
            time.sleep(4 * (i + 1))


if __name__ == "__main__":
    main()
