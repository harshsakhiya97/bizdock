#!/usr/bin/env bash
# Upload site-api/ (BizDock's Zoom and Google forwarders) to bizdock.in/api by FTP:  npm run deploy:api
# Same FTP account and password files as `npm run deploy` (deploy.config); only the folder differs.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f deploy.config ] || { echo "No deploy.config here."; exit 1; }
# shellcheck disable=SC1091
source ./deploy.config
: "${FTP_HOST:?FTP_HOST missing in deploy.config}" "${FTP_USER:?FTP_USER missing}"
API_PATH="${API_FTP_PATH:-/api}"   # the FTP account opens in public_html/bizdock.in, so /api = bizdock.in/api

PASS="${FTP_PASS:-}"
for f in ../deploy.password deploy.password.local local.password ../deploy.password.local ../local.password; do
  if [ -z "$PASS" ] && [ -s "$f" ]; then PASS="$(tr -d '\r\n' < "$f")"; fi
done
if [ -z "$PASS" ]; then read -rsp "FTP password for $FTP_USER@$FTP_HOST: " PASS; echo; fi

SSL=()
[ "${FTP_SECURE:-no}" = "yes" ] && SSL=(--ssl-reqd --ftp-ssl-control)
REMOTE="ftp://${FTP_HOST}:${FTP_PORT:-21}/${API_PATH#/}"
REMOTE="${REMOTE%/}"

cd site-api
for f in .htaccess zoom-oauth.php zoom-webhook.php google-oauth.php; do
  echo "  ▸ $f"
  curl -sS --fail --ftp-create-dirs ${SSL[@]+"${SSL[@]}"} --user "${FTP_USER}:${PASS}" -T "$f" "${REMOTE}/${f}"
done
echo "✓ Uploaded → https://bizdock.in${API_PATH}/"
