#!/bin/bash
# Publie une release GitHub de DroidWeb (alias de publish-release.sh).
# Usage : ./scripts/publier.sh v1.4.2   →  https://github.com/happybug01/DroidWeb/releases/tag/v1.4.2
set -euo pipefail
VERSION="${1:-v1.4.1}"
cd "$(dirname "$0")/.."
exec ./scripts/publish-release.sh "$VERSION"
