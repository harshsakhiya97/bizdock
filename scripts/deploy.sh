#!/usr/bin/env bash
# Build the BizDock admin and upload it by FTP:  npm run deploy
#
# deploy.config holds host, user and folder. The FTP password is never committed: it's read from
# BizDock/deploy.password (the folder above), else deploy.password.local / local.password, or typed when asked.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f deploy.config ] || { echo "No deploy.config here."; exit 1; }
# shellcheck disable=SC1091
source ./deploy.config
: "${FTP_HOST:?FTP_HOST missing in deploy.config}" "${FTP_USER:?FTP_USER missing}" "${FTP_PATH:?FTP_PATH missing}"

PASS="${FTP_PASS:-}"
for f in ../deploy.password deploy.password.local local.password ../deploy.password.local ../local.password; do
  if [ -z "$PASS" ] && [ -s "$f" ]; then PASS="$(tr -d '\r\n' < "$f")"; fi
done
if [ -z "$PASS" ]; then read -rsp "FTP password for $FTP_USER@$FTP_HOST: " PASS; echo; fi

[ -f .env.local ] || { echo ".env.local (Supabase URL and key) is missing."; exit 1; }

echo "▸ Checking and building …"
rm -rf dist
npx tsc -b
npx vite build --base "${BASE_PATH:-/}" --logLevel warn

SSL=()
[ "${FTP_SECURE:-no}" = "yes" ] && SSL=(--ssl-reqd --ftp-ssl-control)
REMOTE="ftp://${FTP_HOST}:${FTP_PORT:-21}/${FTP_PATH#/}"
REMOTE="${REMOTE%/}"

cd dist
# assets first, index.html last: the old page keeps working until the new files are all there
FILES=()
while IFS= read -r f; do FILES+=("$f"); done < <(find . -type f ! -name '.DS_Store' ! -name 'index.html' | sed 's#^\./##' | sort)
FILES+=("index.html")

echo "▸ Uploading ${#FILES[@]} files to ${FTP_HOST}${FTP_PATH} …"
n=0
for f in "${FILES[@]}"; do
  n=$((n + 1))
  printf '  [%d/%d] %s\n' "$n" "${#FILES[@]}" "$f"
  curl -sS --fail --ftp-create-dirs ${SSL[@]+"${SSL[@]}"} --user "${FTP_USER}:${PASS}" -T "$f" "${REMOTE}/${f}"
done
echo "✓ Deployed BizDock admin → ${SITE_URL:-$FTP_HOST}"
