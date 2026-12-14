#!/usr/bin/env sh
# This check scans source lines. It cannot prove dynamic SQL, runtime permissions, or code hidden behind aliases.
set -eu
cd "$(dirname "$0")/.."
exec node scripts/check-architecture.ts "$@"
