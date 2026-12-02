#!/usr/bin/env bash
# Offline Linux qualification. An optional argument selects an installed SDK.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
sdk=$(realpath -- "${1:-$root}")
node=$(realpath -- "$(command -v node)")
package=/app/node_modules/@lazyingart/agintiflow
args=(--unshare-all --die-with-parent --new-session --cap-drop ALL --clearenv
  --dir /empty --setenv HOME /empty --setenv AGINTI_MEMO_ISOLATED_TEST 1
  --setenv AGENT_PROVIDER openai --setenv ALLOW_SHELL_TOOL 1 --setenv AGENT_WRAPPER codex
  --setenv AGINTI_ALLOW_HOSTED_WEB_RESEARCH 1 --setenv AGINTI_ALLOW_MCP_TOOLS 1
  --dev /dev --proc /proc --dir /app --chdir /app --ro-bind "$node" /node)

# Expose only the node executable's shared libraries and the restricted import
# graph. No user home, host sockets, shell, app DB, CLI or provider credentials.
while read -r library; do
  args+=(--ro-bind "$library" "$library")
done < <(ldd "$node" | awk '/=> \/|^[[:space:]]*\// {for (i=1;i<=NF;i++) if ($i ~ /^\//) print $i}')
for file in package.json src/{restricted-memo-service,restricted-application,restricted-application-contract,restricted-openai-responses,openai-chat-parameters,integration-analysis-image,integration-policy,provider-contract,redaction}.js; do
  cmp -- "$root/$file" "$sdk/$file"
  args+=(--ro-bind "$sdk/$file" "$package/$file")
done
args+=(--ro-bind "$root/test/restricted-memo-service.test.mjs" /app/test/restricted-memo-service.test.mjs)
exec bwrap "${args[@]}" --remount-ro / -- /node --permission --allow-fs-read=/app /app/test/restricted-memo-service.test.mjs
