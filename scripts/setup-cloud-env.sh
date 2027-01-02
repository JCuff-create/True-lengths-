#!/usr/bin/env bash
# Prepares a Linux Cloud Agent environment with the same toolchain as CI.
# Safe to rerun. Needs no secrets and never starts the app.
set -euo pipefail

NODE_VERSION="22.24.0"
JAVA_VERSION="25.0.5.1_2"
JAVA_TAG="jdk-25.0.5.1%2B2"

PREFIX="${TL_TOOLCHAIN_PREFIX:-/opt/true-lengths}"
BIN_DIR="${TL_TOOLCHAIN_BIN:-/usr/local/bin}"
PROFILE_FILE="${TL_TOOLCHAIN_PROFILE:-/etc/profile.d/true-lengths-toolchain.sh}"

if [ "$(uname -s)" != "Linux" ]; then
  echo "setup-cloud-env.sh supports Linux only." >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64 | amd64)
    NODE_ARCH="x64"
    NODE_SHA256="041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463"
    JAVA_ARCH="x64"
    JAVA_SHA256="760f91b22c3efc9bd1b64ff950598231be82928cc807e30691a0e7a2995a62c0"
    ;;
  aarch64 | arm64)
    NODE_ARCH="arm64"
    NODE_SHA256="c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85"
    JAVA_ARCH="aarch64"
    JAVA_SHA256="c37879e0d08eeb1baa69fcbb7758cd455b7b1c0ceab1e2a136ccb1713c530984"
    ;;
  *)
    echo "Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

NODE_NAME="node-v${NODE_VERSION}-linux-${NODE_ARCH}"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_NAME}.tar.gz"
JAVA_URL="https://github.com/adoptium/temurin25-binaries/releases/download/${JAVA_TAG}/OpenJDK25U-jdk_${JAVA_ARCH}_linux_hotspot_${JAVA_VERSION}.tar.gz"
NODE_HOME="${PREFIX}/${NODE_NAME}"
JDK_HOME="${PREFIX}/temurin-${JAVA_VERSION}-${JAVA_ARCH}"

as_root() {
  if [ "$(id -u)" = "0" ]; then "$@"; else sudo -n "$@"; fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Downloads an archive, verifies its pinned checksum, then unpacks it.
install_archive() {
  local url="$1" sha="$2" dest="$3"
  if [ -f "${dest}/.tl-sha256" ] && [ "$(cat "${dest}/.tl-sha256")" = "$sha" ]; then
    echo "Already installed: ${dest}"
    return
  fi
  curl --fail --silent --show-error --location --retry 3 --retry-delay 5 -o "${WORK}/archive.tar.gz" "$url"
  echo "${sha}  ${WORK}/archive.tar.gz" | sha256sum --check --status || {
    echo "Checksum mismatch for ${url}" >&2
    exit 1
  }
  mkdir "${WORK}/unpacked"
  tar -xzf "${WORK}/archive.tar.gz" -C "${WORK}/unpacked" --strip-components=1
  echo "$sha" >"${WORK}/unpacked/.tl-sha256"
  chmod -R a+rX "${WORK}/unpacked"
  as_root mkdir -p "$PREFIX"
  as_root rm -rf "$dest"
  as_root mv "${WORK}/unpacked" "$dest"
  rm -f "${WORK}/archive.tar.gz"
}

install_archive "$NODE_URL" "$NODE_SHA256" "$NODE_HOME"
install_archive "$JAVA_URL" "$JAVA_SHA256" "$JDK_HOME"

# Exported variables do not survive a build, so persist the toolchain on disk.
as_root mkdir -p "$BIN_DIR" "$(dirname "$PROFILE_FILE")"
for tool in node npm npx; do
  as_root ln -sfn "${NODE_HOME}/bin/${tool}" "${BIN_DIR}/${tool}"
done
for tool in java javac; do
  as_root ln -sfn "${JDK_HOME}/bin/${tool}" "${BIN_DIR}/${tool}"
done

cat >"${WORK}/profile" <<EOF
export JAVA_HOME="${JDK_HOME}"
case ":\$PATH:" in
  ":${NODE_HOME}/bin:${JDK_HOME}/bin:"*) ;;
  *) export PATH="${NODE_HOME}/bin:${JDK_HOME}/bin:\$PATH" ;;
esac
EOF
as_root install -m 0644 "${WORK}/profile" "$PROFILE_FILE"

# Source the profile from user startup files. The last line wins over a version
# manager, and the first line covers .bashrc returning early when non-interactive.
SOURCE_LINE="if [ -f \"${PROFILE_FILE}\" ]; then . \"${PROFILE_FILE}\"; fi"
for rc in "${HOME}/.profile" "${HOME}/.bashrc"; do
  touch "$rc"
  { grep -vxF "$SOURCE_LINE" "$rc" || true; } >"${WORK}/rc"
  { echo "$SOURCE_LINE"; cat "${WORK}/rc"; echo "$SOURCE_LINE"; } >"$rc"
done

. "$PROFILE_FILE"
hash -r

cd "$(dirname "$0")/.."
npm ci --no-audit --no-fund
# Cache the emulator jars so test runs do not download them.
node_modules/.bin/firebase setup:emulators:firestore
node_modules/.bin/firebase setup:emulators:storage

node --version
npm --version
java -version
