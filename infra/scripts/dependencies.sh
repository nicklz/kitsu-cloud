#!/usr/bin/env bash
# Source from the setup entry point. ensure_tools PROFILE returns nonzero on failure.
# It exports PATH and PYTHON in this shell, plus TERRAFORM for the cloud profile.
# STUDIO_ROOT may name the project directory. All downloaded CLI tools stay inside it
# except for trusted native packages installed with apt or the macOS installer.

studio_dep_note() { printf '  %s\n' "$*" >&2; }
studio_dep_fail() { printf 'Dependency setup failed: %s\n' "$*" >&2; return 1; }
studio_dep_as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif command -v sudo >/dev/null 2>&1; then sudo "$@"
  else studio_dep_fail "This system package needs an administrator. Re-run with sudo available."; fi
}
studio_dep_apt() {
  command -v apt-get >/dev/null 2>&1 || { studio_dep_fail "Debian/Ubuntu apt-get is required to install $*."; return 1; }
  if [ "$studio_dep_apt_ready" != 1 ]; then
    studio_dep_as_root apt-get -o Acquire::Retries=3 update || return 1
    studio_dep_apt_ready=1
  fi
  studio_dep_as_root apt-get -o Acquire::Retries=3 install -y --no-install-recommends "$@"
}

studio_dep_python_ok() {
  # The macOS developer-tools stub can open an installer GUI when executed.
  if [ "$studio_dep_os" = darwin ] && [ "$(command -v "$1" 2>/dev/null)" = /usr/bin/python3 ] && ! /usr/bin/xcode-select -p >/dev/null 2>&1; then return 1; fi
  [ -n "$1" ] && command -v "$1" >/dev/null 2>&1 &&
    "$1" -c 'import sys; sys.exit(sys.version_info < (3, 9))' >/dev/null 2>&1
}
studio_dep_node_ok() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' &&
    npm --version >/dev/null 2>&1
}
studio_dep_tf_ok() {
  [ -n "$1" ] && command -v "$1" >/dev/null 2>&1 &&
    CHECKPOINT_DISABLE=1 "$1" version -json 2>/dev/null |
      "$PYTHON" -c 'import json,sys; v=json.load(sys.stdin)["terraform_version"].split("."); sys.exit(not (int(v[0]) == 1 and int(v[1]) >= 6))' 2>/dev/null
}
studio_dep_aws_ok() {
  local version
  command -v aws >/dev/null 2>&1 || return 1
  version=$(aws --version 2>&1) || return 1
  case "$version" in aws-cli/2.*) ;; *) return 1 ;; esac
  if [ "${STUDIO_NEEDS_BROWSER_LOGIN:-0}" = 1 ]; then
    local minor="${version#aws-cli/2.}"
    [ "${minor%%.*}" -ge 32 ]
  fi
}

studio_dep_fetch() {
  curl --proto '=https' --proto-redir '=https' --location --fail --silent --show-error \
    --connect-timeout 15 --max-time 600 --retry 3 "$1" --output "$2"
}
studio_dep_hash() {
  local actual
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$1") || return 1
  else
    actual=$(shasum -a 256 < "$1") || return 1
  fi
  [ "${actual%% *}" = "$2" ] || { studio_dep_fail "SHA-256 did not match for $(basename "$1")."; return 1; }
}

# Resolve compatible alternatives without changing the user's global PATH.
studio_dep_find_python() {
  local candidate
  for candidate in "${PYTHON:-}" python3 python3.15 python3.14 python3.13 python3.12 python3.11 python3.10 python3.9; do
    if studio_dep_python_ok "$candidate"; then
      PYTHON=$(command -v "$candidate")
      export PYTHON
      return 0
    fi
  done
  return 1
}

studio_dep_check_pkg() {
  local details
  details=$(LC_ALL=C /usr/sbin/pkgutil --check-signature "$1") || return 1
  case "$details" in *"Developer ID Installer: $2"*) ;; *) studio_dep_fail "Unexpected macOS signing identity for $(basename "$1")."; return 1 ;; esac
  /usr/sbin/spctl --assess --type install "$1"
}

studio_dep_python() {
  local candidate
  if studio_dep_find_python; then return 0; fi
  studio_dep_note "Installing Python 3 for setup and packaging"
  if [ "$studio_dep_os" = linux ]; then
    studio_dep_apt python3 || return 1
    if studio_dep_find_python; then return 0; fi
    for candidate in python3.14 python3.13 python3.12 python3.11 python3.10 python3.9; do
      if apt-cache policy "$candidate" | grep -Eq 'Candidate: [0-9]'; then
        studio_dep_apt "$candidate" && studio_dep_find_python && return 0
      fi
    done
  else
    (set -e
      local work
      work=$(mktemp -d "$studio_dep_dir/.python.XXXXXXXX") || exit 1
      trap 'rm -rf "$work"' EXIT
      studio_dep_fetch 'https://www.python.org/ftp/python/3.13.9/python-3.13.9-macos11.pkg' "$work/python.pkg" || exit 1
      studio_dep_check_pkg "$work/python.pkg" 'Python Software Foundation (BMM5U3QVKW)' || exit 1
      studio_dep_as_root /usr/sbin/installer -pkg "$work/python.pkg" -target / || exit 1
    ) || return 1
    PYTHON=/Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13
    if studio_dep_find_python; then return 0; fi
  fi
  studio_dep_fail "Python 3.9 or newer could not be found after installation."
}

# The versioned Node and Terraform digest pins match the publishers' SHASUMS256
# manifests. Linux AWS pins were calculated after verification of both release
# archives against AWS CLI signing key FB5DB77FD5C118B80511ADA8A6310ACC4672475C.
studio_dep_node_install() (
  set -e
  local work version name expected destination
  version=24.22.3
  name="node-v$version-$studio_dep_os-$studio_dep_node_arch"
  case "$studio_dep_os-$studio_dep_node_arch" in
    linux-arm64)  expected=261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8 ;;
    linux-x64)    expected=061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2 ;;
    darwin-arm64) expected=ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd ;;
    darwin-x64)   expected=977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7 ;;
  esac
  work=$(mktemp -d "$studio_dep_dir/.node.XXXXXXXX") || exit 1
  trap 'rm -rf "$work"' EXIT
  destination="$studio_dep_dir/$name"
  studio_dep_note "Installing Node $version and its matching npm"
  studio_dep_fetch "https://nodejs.org/dist/v$version/$name.tar.gz" "$work/node.tar.gz" || exit 1
  studio_dep_hash "$work/node.tar.gz" "$expected" || exit 1
  tar -xzf "$work/node.tar.gz" -C "$work" || exit 1
  if [ ! -d "$destination" ]; then mv "$work/$name" "$destination" || exit 1; fi
  ln -sf "$destination/bin/node" "$studio_dep_dir/bin/node" || exit 1
  ln -sf "$destination/bin/npm" "$studio_dep_dir/bin/npm" || exit 1
)

studio_dep_terraform_install() (
  set -e
  local work version name expected
  version=1.13.5
  name="terraform_${version}_${studio_dep_os}_${studio_dep_tf_arch}.zip"
  case "$studio_dep_os-$studio_dep_tf_arch" in
    linux-amd64)  expected=0dbe3fcc268eb670801af6a6456799d1ae26e72e73797f6c6167e18aafd1fd9a ;;
    linux-arm64)  expected=fc1ddcb403fb57e25bdbdceb1ef2b1a102650c01b4d65dd3410082d2ef8b4417 ;;
    darwin-amd64) expected=92f76865230cbe6bb747e49cb3dc5b44a054324bbdd1a080bb127b326b94c404 ;;
    darwin-arm64) expected=1bf942231235e7e1a4c38c6d7b820e54f526ac487f87d19f0c4a425c6ddb62cb ;;
  esac
  work=$(mktemp -d "$studio_dep_dir/.terraform.XXXXXXXX") || exit 1
  trap 'rm -rf "$work"' EXIT
  studio_dep_note "Installing Terraform $version"
  studio_dep_fetch "https://releases.hashicorp.com/terraform/$version/$name" "$work/terraform.zip" || exit 1
  studio_dep_hash "$work/terraform.zip" "$expected" || exit 1
  unzip -q "$work/terraform.zip" terraform -d "$work" || exit 1
  chmod 0755 "$work/terraform" || exit 1
  mv -f "$work/terraform" "$studio_dep_dir/bin/terraform" || exit 1
)

studio_dep_aws_install() (
  set -e
  local work version name expected
  version=2.42.5
  # The vendor's Linux installer executes its own path without quoting it.
  # A private temporary directory here also supports projects with spaced paths.
  work=$(mktemp -d /tmp/studio-aws.XXXXXXXX) || exit 1
  trap 'rm -rf "$work"' EXIT
  studio_dep_note "Installing AWS CLI $version"
  if [ "$studio_dep_os" = darwin ]; then
    name="AWSCLIV2-$version.pkg"
    studio_dep_fetch "https://awscli.amazonaws.com/$name" "$work/$name" || exit 1
    studio_dep_hash "$work/$name" 9f69f236d7ceb66945c83daa39f95b692c7a6ad8da73bed67d570ee3cfe503d0 || exit 1
    studio_dep_check_pkg "$work/$name" 'AMZN Mobile LLC (94KV3E626L)' || exit 1
    "$PYTHON" - "$studio_dep_dir" "$work/choices.xml" <<'PYCHOICES' || exit 1
import plistlib
import sys
with open(sys.argv[2], "wb") as out:
    plistlib.dump([{"choiceIdentifier": "default", "choiceAttribute": "customLocation",
                    "attributeSetting": sys.argv[1]}], out)
PYCHOICES
    /usr/sbin/installer -pkg "$work/$name" -target CurrentUserHomeDirectory -applyChoiceChangesXML "$work/choices.xml" || exit 1
    ln -sf "$studio_dep_dir/aws-cli/aws" "$studio_dep_dir/bin/aws" || exit 1
  else
    case "$studio_dep_tf_arch" in
      amd64) name="awscli-exe-linux-x86_64-$version.zip"; expected=7694a5b0bdd31ddccdbe9c103849cfe1a2aa4b4768e803a50ae94610aa970800 ;;
      arm64) name="awscli-exe-linux-aarch64-$version.zip"; expected=57cb17bdd0327a5685a12d3255b7a3b223f639f566e934ef3d2fa4557bd71675 ;;
    esac
    studio_dep_fetch "https://awscli.amazonaws.com/$name" "$work/$name" || exit 1
    studio_dep_hash "$work/$name" "$expected" || exit 1
    unzip -q "$work/$name" -d "$work" || exit 1
    "$work/aws/install" --install-dir "$studio_dep_dir/aws-cli" --bin-dir "$studio_dep_dir/bin" --update || exit 1
  fi
)

# Install the optional tunnel client on first use inside WSL/Ubuntu, without sudo.
ensure_dashboard_plugin() (
  set -e
  if command -v session-manager-plugin >/dev/null 2>&1; then return 0; fi
  if [ "$(uname -s)" != Linux ] || ! command -v dpkg-deb >/dev/null 2>&1; then
    studio_dep_fail "Install the Session Manager plugin, then rerun make kube-dashboard: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html"
    return 1
  fi
  local arch digest work dest
  dest="$STUDIO_ROOT/.studio/tools/bin"
  case "$(uname -m)" in
    x86_64|amd64) arch=64bit; digest=53f51fcc67314a4bf85888a38a3967cd41f8d0f28a60a9469a63acf935ba713e ;;
    arm64|aarch64) arch=arm64; digest=914eeca87b18b55356c58be197080f73742b3ca60d3823f0a45670dc9056aa9c ;;
    *) studio_dep_fail "Unsupported Session Manager architecture."; return 1 ;;
  esac
  work=$(mktemp -d "$dest/.session-manager.XXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  studio_dep_note "Installing the AWS Session Manager client for the private browser tunnel"
  studio_dep_fetch "https://s3.amazonaws.com/session-manager-downloads/plugin/1.2.896.0/ubuntu_$arch/session-manager-plugin.deb" "$work/plugin.deb"
  studio_dep_hash "$work/plugin.deb" "$digest"
  dpkg-deb -x "$work/plugin.deb" "$work/pkg"
  mv "$work/pkg/usr/local/sessionmanagerplugin/bin/session-manager-plugin" "$dest/session-manager-plugin"
)

ensure_tools() {
  local profile="${1:-}" root studio_dep_dir studio_dep_os studio_dep_node_arch studio_dep_tf_arch
  local studio_dep_apt_ready=0 chosen_tf
  case "$profile" in cloud|local|dev|test|build) ;; *) studio_dep_fail "Unknown tool profile '$profile'."; return 1 ;; esac
  root="${STUDIO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)}"
  root=$(cd "$root" && pwd -P) || return 1
  studio_dep_dir="$root/.studio/tools"
  case "$(uname -s)" in Linux) studio_dep_os=linux ;; Darwin) studio_dep_os=darwin ;; *) studio_dep_fail "Run setup on Debian, Ubuntu or macOS."; return 1 ;; esac
  case "$(uname -m)" in
    x86_64|amd64) studio_dep_node_arch=x64; studio_dep_tf_arch=amd64 ;;
    arm64|aarch64) studio_dep_node_arch=arm64; studio_dep_tf_arch=arm64 ;;
    *) studio_dep_fail "This setup supports Intel/AMD 64-bit and ARM64."; return 1 ;;
  esac
  mkdir -p "$studio_dep_dir/bin" || return 1
  case ":$PATH:" in *":$studio_dep_dir/bin:"*) ;; *) PATH="$studio_dep_dir/bin:$PATH" ;; esac
  export PATH
  if [ "${STUDIO_CHECK_TOOLS_ONLY:-0}" = 1 ]; then
    if studio_dep_find_python && studio_dep_node_ok && studio_dep_tf_ok "${TERRAFORM:-terraform}" && studio_dep_aws_ok; then
      TERRAFORM=$(command -v "${TERRAFORM:-terraform}"); export TERRAFORM
      return 0
    fi
    studio_dep_fail "A required tool is missing in this shell. Run make install from this checkout in WSL."
    return 1
  fi
  if [ "$studio_dep_os" = linux ] && ! command -v make >/dev/null 2>&1; then
    studio_dep_apt make || return 1
  fi
  if [ "$studio_dep_os" = linux ] && ! command -v curl >/dev/null 2>&1; then
    # Fetch prerequisites only when a release download will actually be needed.
    if ! studio_dep_node_ok || { [ "$profile" = cloud ] && { ! studio_dep_find_python || ! studio_dep_tf_ok "${TERRAFORM:-terraform}" || ! studio_dep_aws_ok; }; }; then
      studio_dep_apt ca-certificates curl || return 1
    fi
  fi
  studio_dep_python || return 1
  # Build and Terraform scripts invoke "python3" directly.
  if ! studio_dep_python_ok python3; then ln -sf "$PYTHON" "$studio_dep_dir/bin/python3" || return 1; fi
  if ! studio_dep_node_ok; then studio_dep_node_install || return 1; fi
  hash -r
  studio_dep_node_ok || { studio_dep_fail "Node 24+ and npm were not found after installation."; return 1; }
  if [ "$profile" = cloud ]; then
    if [ "$studio_dep_os" = linux ] && ! command -v unzip >/dev/null 2>&1 &&
      { ! studio_dep_tf_ok "${TERRAFORM:-terraform}" || ! studio_dep_aws_ok; }; then
      studio_dep_apt unzip || return 1
    fi
    chosen_tf="${TERRAFORM:-terraform}"
    if ! studio_dep_tf_ok "$chosen_tf"; then
      if ! studio_dep_tf_ok terraform; then studio_dep_terraform_install || return 1; fi
      chosen_tf=terraform
    fi
    hash -r
    studio_dep_tf_ok "$chosen_tf" || { studio_dep_fail "Terraform 1.6–1.x was not found after installation."; return 1; }
    TERRAFORM=$(command -v "$chosen_tf")
    export TERRAFORM
    if ! studio_dep_aws_ok; then studio_dep_aws_install || return 1; fi
    hash -r
    studio_dep_aws_ok || { studio_dep_fail "AWS CLI v2 was not found after installation."; return 1; }
  fi
}
