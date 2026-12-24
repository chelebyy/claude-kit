#!/usr/bin/env bash
# Değerlendirme imajını (OpenShell arka ucu) Podman ile kurar ve imaj kimliğini yazar. OpenShell'in çalıştığı yerde, yani
# Windows'ta WSL2'deki dağıtımda ya da Linux'ta doğrudan çalıştırılır:
#   bash claude/models/eval/openshell/build-image.sh <etiket>        ör. localhost/claude-kit-eval:2026-11-29
# Sürümler sabittir ve indirilen her dosya doğrulanır: Node nodejs.org'daki SHASUMS256.txt'ye ve aşağıdaki sabit özete,
# Codex ve Claude Code npm kaydındaki paketlerin sabit sha512 özetine (package-lock "integrity" değeri; Claude Code'un
# linux-x64 paketi tek bir yerel ikili taşır, Node ile çalışmaz). Araç takımı bir ölçüm koşuludur:
# sürüm değişirse yeni bir etiketle kur; sonuç klasörünün kimliğine imaj kimliği girer (README "OpenShell arka ucu").
set -euo pipefail
NODE_VERSION=v26.13.1
NODE_SHA256=5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864
CODEX_VERSION=0.172.0
CODEX_SHA512=609aba5b3dcf1575792d9d0e41cdffa3e829337a4b990ffc9fcb8cdb317f9b43bff33103fae48f4fc2e7d4a191aea47c43a7a89fd61d5a586e780ba755367e7a
CLAUDE_VERSION=2.1.356
CLAUDE_SHA512=d96f31e8d47cbacf7d957b82b5b3b8521efc32091b645e8751689fc1782a307feda5cb49907b34293c18805e9c7ccd55f80698078d5b36e2cdb9a497bbcced22

tag=${1:?kullanım: build-image.sh <etiket>   ör. localhost/claude-kit-eval:2026-11-29}
case "$tag" in -*|*[!A-Za-z0-9._/:@-]*) echo "build-image.sh: geçersiz etiket: $tag" >&2; exit 2 ;; esac
here=$(cd "$(dirname "$0")" && pwd)
ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
cd "$ctx"

node_tar="node-$NODE_VERSION-linux-x64.tar.xz"
curl -fsSL --proto '=https' --tlsv1.2 -o "$node_tar" "https://nodejs.org/dist/$NODE_VERSION/$node_tar"
curl -fsSL --proto '=https' --tlsv1.2 -o SHASUMS256.txt "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
awk -v f="$node_tar" '$2 == f' SHASUMS256.txt > node.sha256
test "$(wc -l < node.sha256)" -eq 1
sha256sum --check --strict node.sha256
echo "$NODE_SHA256  $node_tar" | sha256sum --check --strict -
mv "$node_tar" node.tar.xz

codex_tgz="codex-$CODEX_VERSION-linux-x64.tgz"
curl -fsSL --proto '=https' --tlsv1.2 -o "$codex_tgz" "https://registry.npmjs.org/@openai/codex/-/$codex_tgz"
echo "$CODEX_SHA512  $codex_tgz" | sha512sum --check --strict -
mkdir pkg
tar -xzf "$codex_tgz" -C pkg --no-same-owner --no-same-permissions
cp -a pkg/package/vendor/x86_64-unknown-linux-musl codex
test -x codex/bin/codex

claude_tgz="claude-code-linux-x64-$CLAUDE_VERSION.tgz"
curl -fsSL --proto '=https' --tlsv1.2 -o "$claude_tgz" "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/$claude_tgz"
echo "$CLAUDE_SHA512  $claude_tgz" | sha512sum --check --strict -
mkdir claude-pkg
tar -xzf "$claude_tgz" -C claude-pkg --no-same-owner --no-same-permissions
mkdir claude
cp claude-pkg/package/claude claude/claude
test -x claude/claude

cp "$here/Containerfile" "$here/start.cjs" "$here/start-claude.cjs" .
podman build --pull=missing -t "$tag" -f Containerfile .
echo "image: $tag"
echo "image id: $(podman image inspect --format '{{.Id}}' "$tag")"
