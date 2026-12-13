#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
project_dir="$PWD"

if [[ "$(uname -m)" != arm64 ]]; then
  echo "Build this package on an Apple Silicon Mac." >&2
  exit 1
fi

export PYINSTALLER_CONFIG_DIR="${TMPDIR:-/tmp}/writing-fingerprint-pyinstaller"
.venv/bin/pyinstaller --noconfirm --clean --onedir \
  --name WritingFingerprint \
  --paths "$project_dir" \
  --add-data "$project_dir/local_demo/index.html:." \
  --add-data "$project_dir/models/academic-style-v2:models/academic-style-v2" \
  --distpath local_demo/build/dist \
  --workpath local_demo/build/work \
  --specpath local_demo/build \
  "$project_dir/local_demo/app.py"

mkdir -p 'local_demo/build/release/Writing Fingerprint'
cp -R local_demo/build/dist/WritingFingerprint 'local_demo/build/release/Writing Fingerprint/'
cp local_demo/START.command local_demo/README.txt 'local_demo/build/release/Writing Fingerprint/'
chmod +x 'local_demo/build/release/Writing Fingerprint/START.command'
rm -f 'local_demo/build/Writing-Fingerprint-Mac-Apple-Silicon.zip'
ditto -c -k --keepParent 'local_demo/build/release/Writing Fingerprint' \
  'local_demo/build/Writing-Fingerprint-Mac-Apple-Silicon.zip'
