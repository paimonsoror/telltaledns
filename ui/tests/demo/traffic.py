#!/usr/bin/env python3
"""Synthetic traffic for the screenshot demo (run.sh): each made-up device asks its own mix of
names from its own loopback address, at a rate that rises and falls. 127.0.1.14 is left unnamed
on purpose, to show how an unknown device looks. With `k8s`, the made-up pods of data.py ask
instead, from their own addresses. usage: traffic.py <seconds> [k8s]"""
import math
import random
import socket
import struct
import sys
import threading
import time

SERVER = ("127.0.0.1", 25353)
COMMON = ["www.google.com", "www.youtube.com", "i.ytimg.com", "www.apple.com", "github.com",
          "en.wikipedia.org", "api.spotify.com", "www.netflix.com", "fonts.gstatic.com",
          "cdn.jsdelivr.net", "www.bbc.co.uk", "news.ycombinator.com", "nas.home.arpa"]
ADS = ["googleads.g.doubleclick.net", "pagead2.googlesyndication.com", "app-measurement.com",
       "ads.example.com", "tracker.example.org"]
DEVICES = {
    "127.0.1.11": (3.0, COMMON + ["mail.example.com", "maps.example.com", "www.shop.example"], ADS, 0.12),
    "127.0.1.14": (1.2, COMMON, ADS, 0.10),
    "127.0.4.30": (4.0, COMMON + ["slack.example.com", "zoom.example.com", "docs.example.com",
                                  "login.example.com", "cdn.nx.example"], ["telemetry.example.net"], 0.08),
    "127.0.2.10": (2.5, ["www.youtube.com", "i.ytimg.com", "kids.example.com", "games.example.com",
                         "www.roblox.example"], ADS, 0.22),
    "127.0.2.12": (3.5, ["store.example.com", "cdn.games.example", "voice.example.com",
                         "update.games.example", "old.nx.example"], ADS, 0.10),
    "127.0.3.20": (2.0, ["www.netflix.com", "api.tv-vendor.example", "img.tv-vendor.example"],
                   ["metrics.tv-vendor.example"], 0.35),
    # The thermostat also polls time.example.net every 2.5 s (below): the rhythm strip's loop.
    "127.0.3.21": (0.6, ["api.thermostat.example"], ["telemetry.climate.example"], 0.20),
    "127.0.3.22": (1.0, ["api.spotify.com", "speaker.example.com", "time.example.net"], [], 0.0),
}

# The Kubernetes apps (k8s.toml): (queries per second, names, names a list blocks, their share).
JELLYFIN = (3.0, ["repo.jellyfin.org", "api.themoviedb.org", "image.tmdb.org", "api.thetvdb.com"],
            ["api.opensubtitles.com"], 0.2)
PODS = {
    "127.0.10.11": JELLYFIN,
    "127.0.10.12": JELLYFIN,
    "127.0.10.13": (0.8, ["api.thetvdb.com", "api.themoviedb.org", "indexer.example.net"], [], 0.0),
    "127.0.10.21": (2.0, ["api.met.no", "alerts.home-assistant.io", "pool.ntp.org", "time.cloudflare.com"],
                    ["analytics.home-assistant.io"], 0.25),
    "127.0.10.22": (0.2, ["pool.ntp.org"], [], 0.0),
    "127.0.10.31": (0.3, ["s3.us-west-002.backblazeb2.com", "api.backblazeb2.com"], [], 0.0),
    "127.0.10.41": (1.2, ["grafana.com", "prometheus.example.net"], ["stats.grafana.org"], 0.33),
    "127.0.10.42": (1.0, ["logs.example.net"], [], 0.0),
}
K8S = len(sys.argv) > 2 and sys.argv[2] == "k8s"
if K8S:
    SERVER, DEVICES = ("127.0.0.1", 26353), PODS


def query(name: str) -> bytes:
    q = struct.pack(">HHHHHH", random.randrange(65536), 0x0100, 1, 0, 0, 0)
    for label in name.split("."):
        q += bytes([len(label)]) + label.encode()
    return q + b"\x00" + struct.pack(">HH", 1, 1)


socks = {}
for ip in DEVICES:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind((ip, 0))
    s.setblocking(False)
    socks[ip] = s

end = time.time() + float(sys.argv[1])
t0 = time.time()
sent = 0


def poll():
    """The thermostat's timer, on its own thread: the period is read from whole-second gaps, so
    the loop below, with its 0.25 s steps, is too coarse for a steady one."""
    due = time.time()
    while due < end:
        socks["127.0.3.21"].sendto(query("time.example.net"), SERVER)
        due += 2.5
        time.sleep(max(0.0, due - time.time()))


if not K8S:
    threading.Thread(target=poll, daemon=True).start()
while time.time() < end:
    t = time.time() - t0
    # A daily-looking swell: busier, then quieter, then busier again.
    level = 1.0 + 0.6 * math.sin(t / 90.0) + 0.3 * math.sin(t / 23.0)
    for ip, (rate, names, ads, ad_share) in DEVICES.items():
        n = rate * level * 0.25
        k = int(n) + (1 if random.random() < n - int(n) else 0)
        for _ in range(k):
            name = random.choice(ads) if ads and random.random() < ad_share else random.choice(names)
            socks[ip].sendto(query(name), SERVER)
            sent += 1
        try:
            while True:
                socks[ip].recv(4096)
        except BlockingIOError:
            pass
    time.sleep(0.25)
print("sent", sent)
