#!/usr/bin/env python3
"""Made-up data for the screenshot demo (run.sh): the home network's list files, the Kubernetes
apps' pods (the server's fixture hook reads them instead of an API server), and the lists of the
Kubernetes server. Every list name is invented apart from the demo's own rules. usage: data.py <dir>"""
import json
import pathlib
import sys

out = pathlib.Path(sys.argv[1])
(out / "lists").mkdir(parents=True, exist_ok=True)


def made_up(prefix: str, zone: str, count: int) -> list[str]:
    return [f"||{prefix}{i}.{zone}^" for i in range(count)]


def write(name: str, rules: list[str]) -> None:
    (out / "lists" / f"{name}.txt").write_text("\n".join(rules) + "\n")


ADS = ["doubleclick.net", "googlesyndication.com", "app-measurement.com", "ads.example.com",
       "telemetry.example.net", "telemetry.climate.example", "metrics.tv-vendor.example", "tracker.example.org"]
ads = made_up("ad", "adnet.example", 48_200)
pro = made_up("t", "trackers.example", 151_400) + ads[:29_000]
tv = made_up("beacon", "tv.example", 1_900)
write("ads-and-trackers", [f"||{d}^" for d in ADS] + ads)
write("hagezi-pro", pro + tv[:1_850])
write("smart-tv", tv)
write("malware-domains", made_up("m", "malware.example", 12_600) + ads[-400:])
write("school-allow", [f"||{d}^" for d in ("kids.example.com", "school.example.org", "library.example.org")])
write("new-list-trial", ["||fonts.gstatic.com^", "||cdn.jsdelivr.net^"] + made_up("trial", "new.example", 3_100))
write("telemetry", [f"||{d}^" for d in ("api.opensubtitles.com", "analytics.home-assistant.io", "stats.grafana.org")]
      + made_up("stat", "telemetry.example", 2_400))


def pod(ns, name, owner, ip, labels=None):
    return {
        "metadata": {"name": name, "namespace": ns, "labels": labels or {},
                     "ownerReferences": [{**owner, "controller": True}] if owner else []},
        "spec": {},
        "status": {"phase": "Running", "podIPs": [{"ip": ip}]},
    }


def deploy(ns, app, ip, suffix="6c9f7b-abcde", labels=None):
    rs = suffix.split("-")[0]
    return pod(ns, f"{app}-{suffix}", {"kind": "ReplicaSet", "name": f"{app}-{rs}"}, ip,
               {"pod-template-hash": rs, **(labels or {})})


def sts(ns, app, ip):
    return pod(ns, f"{app}-0", {"kind": "StatefulSet", "name": app}, ip)


pods = [
    deploy("media", "jellyfin", "127.0.10.11"),
    deploy("media", "jellyfin", "127.0.10.12", "6c9f7b-fghij"),
    deploy("media", "sonarr", "127.0.10.13"),
    deploy("home", "home-assistant", "127.0.10.21"),
    sts("home", "mosquitto", "127.0.10.22"),
    pod("jobs", "backup-29300000-x2k4p", {"kind": "Job", "name": "backup-29300000"}, "127.0.10.31"),
    deploy("monitoring", "grafana", "127.0.10.41", labels={"telltaledns.io/group": "infra"}),
    pod("monitoring", "log-shipper-q8m2z", {"kind": "DaemonSet", "name": "log-shipper"}, "127.0.10.42"),
    deploy("kube-system", "coredns", "127.0.10.51"),
    deploy("kube-system", "coredns", "127.0.10.52", "6c9f7b-fghij"),
    deploy("local-path-storage", "local-path-provisioner", "127.0.10.53"),
    sts("telltale", "telltale", "127.0.10.61"),
]
namespaces = [{"metadata": {"name": n, "labels": {"telltaledns.io/group": n} if n in ("media", "home") else {}}}
              for n in ("home", "jobs", "kube-system", "local-path-storage", "media", "monitoring", "telltale")]
(out / "k8s.json").write_text(json.dumps({"pods": {"items": pods}, "namespaces": {"items": namespaces}}))
