#!/bin/sh
# REQ: DOC-002, DOC-006 — every screenshot for the site (site/assets/shots/) and the README's
# dashboard (docs/images/), on made-up networks, so no real network ever appears in them. Starts
# two stub upstreams, a fresh server with demo.toml (a home network) and one with k8s.toml
# (Kubernetes apps), sends synthetic traffic, runs shots.spec.ts, and turns its captures into
# progressive JPEGs (encode.py). Nothing here is real: every device, name, and address is invented.
#
#   (cd ui && npm run build) && cargo build -p telltale     # the binary embeds the UI
#   ui/tests/demo/run.sh [seconds [playwright args]]
#     840 seconds (the default) fills the 15-minute charts; `run.sh 120 -g "add to group"`
#     retakes one picture.
#
# Both servers only listen on loopback and have the update check off. To make sure nothing can
# leave the machine at all, run it in a network namespace that has only loopback:
#   unshare --map-root-user --net sh -c 'ip link set lo up && ui/tests/demo/run.sh'
#
# Needs python3 with Pillow, the debug binary (or TELLTALE_BIN), and the UI's Playwright browsers.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
bin=${TELLTALE_BIN:-$repo/target/debug/telltale}
secs=${1:-840}
[ $# -gt 0 ] && shift
work=$(mktemp -d "${TMPDIR:-/tmp}/telltale-demo.XXXXXX")

python3 "$here/data.py" "$work"
for f in demo k8s; do sed "s#__DEMO__#$work#g" "$here/$f.toml" > "$work/$f.toml"; done

pids=""
cleanup() { [ -n "$pids" ] && kill $pids 2>/dev/null || true; }
trap cleanup EXIT INT TERM

# serve <config> <api port> <log> [NAME=value ...]
serve() {
  config=$1 port=$2 log=$3
  shift 3
  env TELLTALE_BOOTSTRAP_ADMIN_USER=admin TELLTALE_BOOTSTRAP_ADMIN_PASSWORD='correct horse battery' \
    "$@" "$bin" run -c "$config" > "$log" 2>&1 & pids="$pids $!"
  i=0
  until curl -fs -m1 -o /dev/null "http://127.0.0.1:$port/readyz"; do
    i=$((i + 1))
    if [ "$i" -gt 60 ]; then echo "the server didn't start; see $log" >&2; exit 1; fi
    sleep 0.5
  done
}

python3 "$here/stub.py" 25401 8 30 & pids="$pids $!"
python3 "$here/stub.py" 25402 12 45 & pids="$pids $!"
serve "$work/demo.toml" 28053 "$work/demo.log"
# The pod fixture turns the Kubernetes pages on, so only this server gets it.
serve "$work/k8s.toml" 28063 "$work/k8s.log" TELLTALE_KUBERNETES_FIXTURE="$work/k8s.json"

# The traffic goes on while the pictures are taken (the wall's live queries, the rates).
echo "sending traffic; the pictures start after ${secs}s (logs in $work)"
python3 "$here/traffic.py" $((secs + 900)) & pids="$pids $!"
python3 "$here/traffic.py" $((secs + 900)) k8s & pids="$pids $!"
sleep "$secs"

mkdir -p "$repo/docs/images" "$repo/ui/.shots/site"
cd "$repo/ui"
status=0
npx playwright test -c tests/demo/playwright.config.ts "$@" || status=$?
python3 "$here/encode.py" "$repo/ui/.shots/site" "$repo/site/assets/shots"
exit "$status"
