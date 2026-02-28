#!/usr/bin/env bash
set -euo pipefail

# Build standalone binaries for fragment-simulate.
#
# Uses Node.js Single Executable Applications (SEA) when available (Node >= 20),
# otherwise falls back to `pkg` if installed.
#
# Usage:
#   ./build-binaries.sh          # build for current platform
#   ./build-binaries.sh --all    # build for linux, macos, windows

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Ensure build is up to date
echo "Building TypeScript..."
npm run build

OUT_DIR="$SCRIPT_DIR/bin"
mkdir -p "$OUT_DIR"

# ── Node.js SEA (>= 20) ────────────────────────────────────────────────────

if node -e "process.exit(parseInt(process.version.slice(1)) >= 20 ? 0 : 1)" 2>/dev/null; then
  echo "Using Node.js Single Executable Application..."

  # Create SEA config
  cat > "$OUT_DIR/sea-config.json" << 'EOF'
{
  "main": "dist/cli/index.js",
  "output": "bin/sea-prep.blob",
  "disableExperimentalSEAWarning": true
}
EOF

  # Generate the blob
  node --experimental-sea-config "$OUT_DIR/sea-config.json"

  # Copy node binary and inject the blob
  PLATFORM="$(uname -s | tr '[:upper:]' '[:lower:]')"
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64) ARCH="x64" ;;
    aarch64|arm64) ARCH="arm64" ;;
  esac

  BINARY_NAME="fragment-simulate-${PLATFORM}-${ARCH}"
  cp "$(command -v node)" "$OUT_DIR/$BINARY_NAME"

  if [[ "$PLATFORM" == "darwin" ]]; then
    codesign --remove-signature "$OUT_DIR/$BINARY_NAME" 2>/dev/null || true
    npx postject "$OUT_DIR/$BINARY_NAME" NODE_SEA_BLOB "$OUT_DIR/sea-prep.blob" \
      --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 \
      --macho-segment-name NODE_SEA
    codesign --sign - "$OUT_DIR/$BINARY_NAME" 2>/dev/null || true
  else
    npx postject "$OUT_DIR/$BINARY_NAME" NODE_SEA_BLOB "$OUT_DIR/sea-prep.blob" \
      --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
  fi

  chmod +x "$OUT_DIR/$BINARY_NAME"
  rm -f "$OUT_DIR/sea-prep.blob" "$OUT_DIR/sea-config.json"

  echo "Built: $OUT_DIR/$BINARY_NAME"
  echo "Test with: $OUT_DIR/$BINARY_NAME --help"

else
  echo "Node.js < 20 detected. Attempting pkg fallback..."

  if ! command -v pkg &>/dev/null; then
    echo "Neither Node SEA nor pkg available. Install pkg: npm i -g @yao-pkg/pkg"
    exit 1
  fi

  TARGETS="node18-linux-x64,node18-macos-x64,node18-macos-arm64,node18-win-x64"
  if [[ "${1:-}" != "--all" ]]; then
    TARGETS="node18-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/aarch64/arm64/;s/x86_64/x64/')"
  fi

  pkg dist/cli/index.js \
    --targets "$TARGETS" \
    --output "$OUT_DIR/fragment-simulate" \
    --compress GZip

  echo "Built binaries in $OUT_DIR/"
  ls -lh "$OUT_DIR/"
fi
