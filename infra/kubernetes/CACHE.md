# Cluster sampler and its Redis cache

The studio-monitor namespace runs a Node.js 24 CronJob every 15 minutes. It lists nodes and pods, reads node CPU and memory from metrics.k8s.io when available, checks the API server's /readyz endpoint, then publishes a sanitized snapshot to the studio API over HTTPS. Node IDs are shortened SHA-256 hashes of Kubernetes node UIDs. Node names, IPs, workload names, container details and tokens stay inside the cluster.

The cache runs on the existing Kubernetes nodes. Its ClusterIP Service listens on 6379 inside the cluster. A NetworkPolicy allows incoming connections from pods with the studio-sampler label in the same namespace. The Deployment uses a generated password from studio-cache-auth, a 24 MB Redis dataset limit, allkeys-lru eviction, an 80 MiB container limit and ephemeral storage. A Redis restart clears the cache. Published studio history remains in the application database.

## Readings and recovery

The collector records live node capacity in millicores and bytes. The snapshot's taken field identifies when the collector finished reading Kubernetes. CPU and RAM usage retain each metric server timestamp in metricsTaken. An unavailable gauge or a reading older than five minutes yields null. Zero is reserved for an observed value of zero. Cluster metricsTaken is the oldest included gauge timestamp. A successful /readyz response yields true. A server-side readiness failure yields false. An inaccessible or unauthorized check yields null.

Node pod and restart counts cover assigned nonterminal pods, including init and ephemeral container restarts. The cluster phase counts also include unassigned, succeeded, failed and unknown pods. The sampler retains one hour of Kubernetes major/minor version discovery in Redis. Pod states, readiness and utilization always come from the current API read.

Redis stores up to 96 recent snapshots with a 24-hour TTL. A failed upload stays in a sorted, bounded queue containing at most 24 entries from the last six hours. Each run sends the newest sample first, then retries up to four older samples. A retried Kubernetes Job reuses its cached sample. Both replay and API insertion retain the original taken value, which is the database deduplication key. If Redis is unavailable, the sampler posts the fresh sample directly. A failed direct upload makes the Job fail, allowing the Kubernetes retry policy to act. Invalid or oversized snapshots receive a permanent rejection. Transient HTTP, transport and credential failures can be retried within the six-hour window.

An observed cache summary has the shape below. The numbers shown are examples. hits and misses are cumulative Redis keyspace counters since process start. keys comes from DBSIZE, usedBytes from INFO and queued from the retry index just before the current sample is staged. When the Redis connection or counters are unavailable, the sampler sends only {"state":"unavailable"}.

```json
{
  "state": "ready",
  "hits": 37,
  "misses": 8,
  "keys": 19,
  "usedBytes": 1396736,
  "queued": 2
}
```

## Bootstrap contract

| Resource | Value |
| --- | --- |
| Namespace | studio-monitor |
| Cache Deployment and ClusterIP | studio-redis |
| Cache credential | Secret studio-cache-auth, password key, random hexadecimal value of at least 32 characters |
| Sampler code | ConfigMap studio-node-collector, collector.mjs key |
| Publish credential | Secret studio-publisher, STUDIO_URL and CLUSTER_TOKEN keys |
| CronJob | studio-sampler |
| Collector identity | ServiceAccount studio-observer |
| Schedule | Every 15 minutes in UTC |
| Cache integration test | node --test application/tests/collector.test.mjs. The optional local Redis test auto-enables when redis-server is installed. |

Create the namespace, credential and ConfigMap, apply infra/kubernetes/cache.yaml, wait for the studio-redis Deployment to become ready, then apply infra/kubernetes/kubernetes.yaml. The existing bootstrap Job can run from cronjob/studio-sampler and verify its first successful upload. Both workloads tolerate a single-node installation.
