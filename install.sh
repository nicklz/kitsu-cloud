#!/usr/bin/env bash
# Entry point shared by GNU Make and new machines. Compatible with Bash 3.2.
set -euo pipefail
set +x
cd "$(dirname "$0")"
export STUDIO_ROOT="$PWD" AWS_PAGER="" AWS_CLI_AUTO_PROMPT=off AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1
command_name=${1:-install}
if [[ -z ${NO_COLOR+x} && ${STUDIO_PLAIN:-0} != 1 && ( ${STUDIO_COLOR:-auto} == always || ( -t 1 && ${TERM:-dumb} != dumb ) ) ]]; then
  ink=$'\033[1;35m'; sage=$'\033[1;32m'; muted=$'\033[36m'; reset=$'\033[0m'
else
  ink=''; sage=''; muted=''; reset=''
fi
if [[ -t 1 && ${STUDIO_PLAIN:-0} != 1 && ${TERM:-dumb} != dumb ]]; then
  brush='🎨'; check='✓'; mark='◆'
  case "$command_name" in install|up) brush='🌱';; down) brush='🧹';; reset) brush='♻️';; status|doctor) brush='🩺';; verify-email|test-email) brush='✉️';; plan) brush='🗺️';; build) brush='📦';; owner-key|deposits) brush='🔑';; test) brush='🧪';; esac
else
  brush='[studio]'; check='[ok]'; mark='[step]'
fi
banner(){ printf '\n%s%s  Liz’s Open Studio%s  %s/  %s%s\n' "$ink" "$brush" "$reset" "$muted" "$1" "$reset"; }
section(){ printf '\n%s%s  %s%s\n' "$ink" "$mark" "$1" "$reset"; }
ready(){ printf '%s%s  %s%s\n' "$sage" "$check" "$1" "$reset"; }
help_screen(){
 banner "command palette"
 printf '\n%s%-21s  %s%s\n' "$ink" 'make install' 'Set up missing tools, sign in, build, deploy and seed AWS' "$reset"
 printf '  %-19s  %s\n' 'make login' 'Sign in or renew a personal AWS session without deploying' 'make guide' 'Open the illustrated credential and sender setup guide' 'make up' 'Build and auto-apply using your saved settings' 'make up configure' 'Pick a profile, sender and worker count before applying' 'make down configure' 'Pick a profile and confirm the stack before destroying' 'make links' 'Print the live URLs, sign-ins, AWS resources and costs' 'make kube-dashboard' 'Open the private Kubernetes UI through Session Manager' 'make plan' 'Preview infrastructure changes without creating AWS resources' 'make doctor' 'Check the tools and active AWS identity' 'make status' 'Show URLs, database and Kubernetes node' 'make seed' 'Initialize schema and sample data idempotently' 'make verify-email' 'Check sender identity and SES production access' 'make test-email' 'Send one reminder to the AWS mailbox simulator' 'make deposits' 'Connect optional Stripe credentials privately' 'make owner-key' 'Show the confidential organizer key' 'make down' 'Immediately destroy this stack and its data; keep local settings' 'make reset' 'Destroy, recreate and reseed this stack' 'make dev' 'Start a local studio with SQLite' 'make local-key' 'Show the private local editor / organizer key' 'make test' 'Run the project test suites' 'make build' 'Build the website and AWS Lambda ZIPs' 'make clean' 'Remove local build output'
}
case "$command_name" in
  help) help_screen; exit ;;
  clean) rm -rf -- dist; ready "Build output removed; AWS state is preserved."; exit ;;
  guide)
    banner "setup field guide"
    if command -v python3 >/dev/null 2>&1 && ( [[ "$(uname -s)" != Darwin || "$(command -v python3)" != /usr/bin/python3 ]] || /usr/bin/xcode-select -p >/dev/null 2>&1 ); then
      exec python3 infra/scripts/guide.py
    fi
    cat SETUP.md; exit ;;
  dev|test|build) profile="$command_name" ;;
  local-key) profile=local ;;
  install|login|up|up-configure|down-configure|links|kube-dashboard|plan|down|reset|doctor|seed|status|verify-email|test-email|owner-key|deposits) profile=cloud ;;
  *) printf 'Unknown command. Run make help.\n' >&2; exit 2 ;;
esac
# Keep stdout of this command suitable for piping directly into a password manager.
if [[ "$command_name" == owner-key || "$command_name" == local-key ]]; then exec 3>&1 1>&2; fi
banner "$command_name"
section "1  ·  Check tools"
source infra/scripts/dependencies.sh
studio_dep_note(){
  case "$*" in
    *"Node "*) printf '  %s↗  Node.js and bundled npm · https://nodejs.org/en/download%s\n' "$muted" "$reset" >&2 ;;
    *"Terraform "*) printf '  %s↗  Terraform CLI · https://developer.hashicorp.com/terraform/install%s\n' "$muted" "$reset" >&2 ;;
    *"AWS CLI "*) printf '  %s↗  AWS CLI · https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html%s\n' "$muted" "$reset" >&2 ;;
    *"Python "*) printf '  %s↗  Python · https://www.python.org/downloads/%s\n' "$muted" "$reset" >&2 ;;
  esac
  printf '  %s%s  %s%s\n' "$muted" "$mark" "$*" "$reset" >&2; }
case "$command_name" in
  up|down|links|status|owner-key|kube-dashboard) export STUDIO_CHECK_TOOLS_ONLY=1 ;;
esac
case "$command_name" in
  install|login|up-configure|down-configure) export STUDIO_NEEDS_BROWSER_LOGIN=1 ;;
esac
ensure_tools "$profile"
if [[ "$command_name" == kube-dashboard ]]; then ensure_dashboard_plugin; fi
ready "Python · $("$PYTHON" --version 2>&1)"
ready "Node.js · $(node --version)    npm · $(npm --version 2>/dev/null)"
if [[ "$profile" == cloud ]]; then
  ready "Terraform · $("$TERRAFORM" version -json | "$PYTHON" -c 'import json,sys;print(json.load(sys.stdin)["terraform_version"])')"
  ready "AWS CLI · $(aws --version 2>&1)"
fi
case "$command_name" in
  test)
    section "2  ·  Test the studio"
    node --test application/tests/*.test.mjs
    for test in application/tests/*.py infra/tests/*.py; do "$PYTHON" "$test"; done
    ready "All suites passed." ;;
  build)
    section "2  ·  Package the website and Lambda functions"
    node application/scripts/build.mjs
    "$PYTHON" infra/scripts/aws_bundle.py
    ready "Artifacts are in dist/." ;;
  dev)
    section "2  ·  Open the local studio"
    printf '  http://localhost:%s\n' "${PORT:-5173}"
    exec node application/scripts/dev.mjs ;;
  local-key) exec node application/scripts/local-owner.mjs >&3 ;;
  owner-key) exec "$PYTHON" infra/scripts/lifecycle.py "$command_name" >&3 ;;
  *) exec "$PYTHON" infra/scripts/lifecycle.py "$command_name" ;;
esac

