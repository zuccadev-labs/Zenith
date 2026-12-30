#!/usr/bin/env bash
# The Helm chart on a real Kubernetes (kind, in Docker), under traffic: a rolling update, a pod killed without
# warning, MongoDB away for a while, and the autoscaler. Free, and it removes everything it creates.
#
#   tools/kind-test/run.sh              # builds the image from this checkout
#   IMAGE=ghcr.io/zuccadev-labs/zenith-backend:0.5.0 tools/kind-test/run.sh
#   KEEP=1 tools/kind-test/run.sh       # leaves the cluster (kind delete cluster --name zenith-test)
#
# Needs docker and kind, about 4 GB of memory. Everything else runs in containers.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
name=zenith-test node=zenith-test-control-plane
helm_image="${HELM_IMAGE:-alpine/helm:4.3.2@sha256:a3b9d617c0c30a6c488cebb429c4ba83995a26dc2184599af5fd408a361b2e67}" k6_image="${K6_IMAGE:-grafana/k6:latest}" mongo_image="${MONGO_IMAGE:-mongo:8}"
image="${IMAGE:-zenith-backend:kind-test}"
work="$(mktemp -d)"
say() { printf '\n▶ %s\n' "$*"; }
k() { docker exec -i "$node" kubectl --kubeconfig /etc/kubernetes/admin.conf "$@"; }
cleanup() {
  code=$?
  if [ "$code" != 0 ]; then
    k get pods -o wide 2>/dev/null || true
    k get events --sort-by=.lastTimestamp 2>/dev/null | tail -15 || true
    k logs -l app.kubernetes.io/name=zenith --tail=15 --prefix 2>/dev/null || true
  fi
  [ -n "${KEEP:-}" ] || kind delete cluster --name "$name" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$code"
}
# Before the trap: a cluster that was already there is not this script's to delete.
if kind get clusters 2>/dev/null | grep -qx "$name"; then
  echo "✗ a kind cluster named $name already exists: kind delete cluster --name $name" >&2
  rm -rf "$work"
  exit 1
fi
trap cleanup EXIT

[ -n "${IMAGE:-}" ] || { say "build $image"; docker build -q -t "$image" "$root/zenith-backend"; }
docker tag "$image" zenith-kind:one && docker tag "$image" zenith-kind:two

say "cluster"
kind create cluster --name "$name" --kubeconfig "$work/kubeconfig" --wait 120s
docker pull -q "$mongo_image" >/dev/null 2>&1 || true
# One archive per platform: `kind load docker-image` fails with images pulled for a single platform.
for i in zenith-kind:one zenith-kind:two "$k6_image" "$mongo_image"; do
  docker save "$i" | docker exec -i "$node" ctr --namespace=k8s.io images import --snapshotter=overlayfs - >/dev/null
done

say "MongoDB, secrets and the chart (2 replicas)"
rand() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
k apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Pod
metadata: { name: mongodb, labels: { app: mongodb } }
spec:
  containers:
    - { name: mongodb, image: "$mongo_image", imagePullPolicy: IfNotPresent, ports: [{ containerPort: 27017 }] }
---
apiVersion: v1
kind: Service
metadata: { name: mongodb }
spec: { selector: { app: mongodb }, ports: [{ port: 27017 }] }
---
apiVersion: v1
kind: Secret
metadata: { name: zenith-secrets }
stringData:
  APP1_MASTER_KEY: "$(rand)$(rand)"
  APP2_MASTER_KEY: "$(rand)$(rand)"
  MONGO_URI: "mongodb://mongodb:27017/"
  FILE_SIGNING_KEY: "$(rand)"
  AUDIT_SIGNING_KEY: "$(rand)"
  WEBHOOK_SECRETS_KEY: "$(rand)"
YAML
k wait --for=condition=Ready pod/mongodb --timeout=120s >/dev/null
cat > "$work/values.yaml" <<YAML
image: { repository: zenith-kind, tag: one, pullPolicy: IfNotPresent }
ingress: { enabled: false }
replicaCount: 2
persistence: { shared: true } # the test keeps no files
autoscaling: { enabled: false }
resources: { requests: { cpu: 100m, memory: 200Mi }, limits: { cpu: "1", memory: 600Mi } }
extraConfig: []
env:
  - { name: DENO_ENV, value: production }
  - { name: ZENITH_RATE_LIMIT_PER_MINUTE, value: "1000000" }
YAML
helm() {
  docker run --rm --network host -v "$work:/work" -v "$root/k8s/helm/zenith:/chart:ro" -e KUBECONFIG=/work/kubeconfig "$helm_image" "$@"
}
chmod 755 "$work" && chmod 644 "$work/kubeconfig" "$work/values.yaml"
helm upgrade --install zenith /chart -f /work/values.yaml --wait --timeout 4m >/dev/null
k get pods -o wide

# traffic <name> <seconds> <requests a second> <path>
traffic() {
  k create configmap "k6-$1" --from-literal=t.js="
    import http from 'k6/http';
    export const options = { scenarios: { s: { executor: 'constant-arrival-rate', rate: $3, timeUnit: '1s', duration: '$2s', preAllocatedVUs: 50, maxVUs: 300 } } };
    export default () => { http.get('http://zenith:1409$4', { timeout: '10s' }); };
    export function handleSummary(d) { const m = d.metrics; return { stdout: 'RESULT ' + JSON.stringify({ requests: m.http_reqs.values.count, failed: m.http_req_failed.values.passes, p95ms: Math.round(m.http_req_duration.values['p(95)']) }) + '\n' }; }" >/dev/null
  k apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Pod
metadata: { name: k6-$1 }
spec:
  restartPolicy: Never
  containers:
    - { name: k6, image: "$k6_image", imagePullPolicy: IfNotPresent, args: ["run", "-q", "/t/t.js"], volumeMounts: [{ name: t, mountPath: /t }] }
  volumes: [{ name: t, configMap: { name: k6-$1 } }]
YAML
  k wait --for=condition=Ready "pod/k6-$1" --timeout=60s >/dev/null
}
result() {
  k wait --for=jsonpath='{.status.phase}'=Succeeded "pod/k6-$1" --timeout=180s >/dev/null
  k logs "k6-$1" | sed -n 's/^RESULT //p'
}
failed() { sed -E 's/.*"failed":([0-9]+).*/\1/'; }

say "1. rolling update under traffic (50 requests a second that read the database)"
traffic update 75 50 /ready
helm upgrade zenith /chart -f /work/values.yaml --set image.tag=two --wait --timeout 4m >/dev/null
update="$(result update)"; echo "$update"

say "2. a pod killed without warning, under traffic"
traffic kill 25 50 /ready
sleep 5
k delete "$(k get pods -l app.kubernetes.io/name=zenith -o name | head -1)" --grace-period=0 --force >/dev/null 2>&1
crash="$(result kill)"; echo "$crash"

say "3. MongoDB stops answering for 20 s: the pods leave the Service and come back without restarting"
mongo_pid="$(docker exec "$node" pgrep -x mongod)"
docker exec "$node" kill -STOP "$mongo_pid"
sleep 20
echo "ready during: $(k get pods -l app.kubernetes.io/name=zenith --no-headers | awk '{print $2}' | tr '\n' ' ')"
docker exec "$node" kill -CONT "$mongo_pid"
k wait --for=condition=Ready pod -l app.kubernetes.io/name=zenith --timeout=60s >/dev/null
restarts="$(k get pods -l app.kubernetes.io/name=zenith -o jsonpath='{range .items[*]}{.status.containerStatuses[0].restartCount}{"\n"}{end}' | awk '{s+=$1} END {print s+0}')"
echo "restarts: $restarts"

scaled=skipped
if [ -z "${NO_HPA:-}" ]; then
  say "4. autoscaler (metrics-server and the chart's HPA)"
  k apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/${METRICS_SERVER:-v0.8.0}/components.yaml" >/dev/null
  k -n kube-system patch deployment metrics-server --type=json \
    -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]' >/dev/null
  k -n kube-system rollout status deployment/metrics-server --timeout=120s >/dev/null
  helm upgrade zenith /chart -f /work/values.yaml --set image.tag=two --set autoscaling.enabled=true \
    --set autoscaling.maxReplicas=5 --set autoscaling.targetMemoryUtilizationPercentage=null --wait --timeout 4m >/dev/null
  traffic scale 100 300 /ready
  scaled=2
  for _ in $(seq 1 18); do
    now="$(k get deployment zenith -o jsonpath='{.status.readyReplicas}')"
    [ "${now:-0}" -gt "$scaled" ] && scaled="$now"
    sleep 5
  done
  k get hpa zenith; result scale; echo "most replicas ready: $scaled"
fi

say "summary"
printf 'rolling update: %s\npod killed:     %s\nrestarts with MongoDB away: %s\nreplicas under load: %s\n' "$update" "$crash" "$restarts" "$scaled"
[ "$(echo "$update" | failed)" = 0 ] || { echo "✗ the rolling update lost requests"; exit 1; }
[ "$restarts" = 0 ] || { echo "✗ pods restarted because of the database"; exit 1; }
[ "$scaled" = skipped ] || [ "$scaled" -gt 2 ] || { echo "✗ the autoscaler added no replica"; exit 1; }
echo "✓ done"
