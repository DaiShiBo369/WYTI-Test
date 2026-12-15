"""Compatibility entry point. Use the same catalog and scorer as the website."""
from pathlib import Path
import subprocess
import sys

if __name__ == "__main__":
    subprocess.run(
        ["node", str(Path(__file__).with_name("simulate.mjs")), *sys.argv[1:]],
        check=True,
    )
