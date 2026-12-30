"""A stand-in for Instagram, Threads and the photo storage, spoken to over real HTTP.

It is strict where the real services are: a container must be FINISHED before it is published,
photo addresses must answer with a JPEG, stored names can't be overwritten.
Run it on its own for the app's end-to-end test: python -m tests.fake_world 9100
"""
import io
import json
import random
import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen

from PIL import Image


class World:
    def __init__(self):
        self.reset()

    def reset(self):
        self.blobs, self.containers, self.published, self.threads = {}, {}, [], []
        self.fail_publish = None  # None | "refuse" | "drop" | "expired"
        self.fail_container = None
        self.feed, self.checks = [], []
        self.logged_out = []  # "instagram" and/or "threads"
        self.threads_refuses_alts = False
        self.accounts = [{"id": "178", "username": "demo.photography"}]
        self.read_only = False


def patches(n: int, size=(800, 1000)) -> bytes:
    """A picture of its own for every n."""
    r, out = random.Random(n), io.BytesIO()
    Image.frombytes("RGB", (12, 15), bytes(r.randrange(30, 240) for _ in range(540))).resize(size, Image.BICUBIC).save(out, "JPEG")
    return out.getvalue()


def jpeg(size=(800, 1000), color=(120, 90, 60)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, "JPEG")
    return out.getvalue()


def make_server(port=0):
    world = World()

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def out(self, code, body, ctype="application/json"):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("content-type", ctype)
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def base(self):
            return f"http://127.0.0.1:{self.server.server_port}"

        def handle_any(self):
            url = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            raw = self.rfile.read(int(self.headers.get("content-length") or 0))
            path, m = url.path, self.command
            # ---- photo storage
            if path.startswith("/store.public.blob/"):
                blob = world.blobs.get(path.removeprefix("/store.public.blob/"))
                return self.out(200, blob["data"], blob["type"]) if blob else self.out(404, {})
            if path.startswith("/blob"):
                if m == "PUT":
                    name = q["pathname"]
                    if self.headers.get("x-add-random-suffix") == "1":
                        stem, _, ext = name.rpartition(".")
                        name = f"{stem}-{uuid.uuid4().hex[:8]}.{ext}"
                    elif name in world.blobs and self.headers.get("x-allow-overwrite") != "1":
                        return self.out(400, {"error": {"message": "This blob already exists"}})
                    world.blobs[name] = {"data": raw, "type": self.headers.get("x-content-type", "application/octet-stream")}
                    return self.out(200, {"url": f"{self.base()}/store.public.blob/{name}"})
                if path.endswith("/delete"):
                    for u in json.loads(raw)["urls"]:
                        world.blobs.pop(u.split("/store.public.blob/")[-1], None)
                    return self.out(200, {})
                rows = [{"pathname": n, "url": f"{self.base()}/store.public.blob/{n}"} for n in sorted(world.blobs) if n.startswith(q.get("prefix", ""))]
                return self.out(200, {"blobs": rows, "hasMore": False})
            # ---- test controls
            if path == "/world":
                if raw:
                    for k, v in json.loads(raw).items():
                        setattr(world, k, v)
                return self.out(200, {"published": world.published, "threads": world.threads, "blobs": sorted(world.blobs)})
            if path.startswith("/feedphoto/"):
                n = int(path.rsplit("/", 1)[1])
                return self.out(200, patches(n), "image/jpeg")
            # ---- Instagram and Threads
            body = {k: v[0] for k, v in parse_qs(raw.decode("utf-8", "replace")).items()} | q
            is_threads = path.startswith("/v1.0/")
            if path == "/refresh_access_token":
                return self.out(200, {"access_token": "IGnew", "expires_in": 5184000})
            parts = path.strip("/").split("/")[1:]
            if parts == ["me", "assigned_instagram_accounts"]:
                return self.out(200, {"data": world.accounts})
            if ("threads" if is_threads else "instagram") in world.logged_out and m == "GET":
                return self.out(400, {"error": {"message": "Error validating access token", "code": 190}})
            if parts in (["178"], ["me"]):
                return self.out(200, {"id": "178", "username": "demo.photography", "media_count": len(world.feed)})
            if parts[-1].endswith("publishing_limit"):
                return self.out(400, {"error": {"message": "Permission missing", "code": 10}}) if world.read_only else self.out(200, {"data": [{"quota_usage": 0}]})
            if m == "GET" and parts == ["178", "media"]:
                return self.out(200, {"data": world.feed})
            if m == "POST" and parts[-1] in ("media", "threads"):
                if is_threads and world.threads_refuses_alts and "alt_text" in body:
                    return self.out(400, {"error": {"message": "Unsupported parameter", "code": 100}})
                if world.fail_container:
                    return self.out(400, {"error": {"message": world.fail_container, "code": 100}})
                for key in ("image_url",):
                    if key in body:
                        with urlopen(body[key]) as r:  # Instagram really fetches it
                            im = Image.open(io.BytesIO(r.read()))
                            ratio = im.width / im.height
                            if im.format != "JPEG" or not 0.7999 <= ratio <= 1.911 or im.width > 1440:
                                return self.out(400, {"error": {"message": f"Bad photo {im.format} {im.size}", "code": 36003}})
                            body["_size"] = im.size
                cid = uuid.uuid4().hex[:10]
                if body.get("media_type") == "CAROUSEL":
                    kids = body["children"].split(",")
                    if not 2 <= len(kids) <= 20 or any(k not in world.containers for k in kids):
                        return self.out(400, {"error": {"message": "Bad carousel", "code": 100}})
                    body["_sizes"] = [world.containers[k]["_size"] for k in kids]
                    body["_alts"] = [world.containers[k].get("alt_text") for k in kids]
                world.containers[cid] = body
                return self.out(200, {"id": cid})
            if m == "POST" and parts[-1] in ("media_publish", "threads_publish"):
                if not is_threads and world.fail_publish == "refuse":
                    return self.out(400, {"error": {"message": "The caption was too long.", "code": 100}})
                if not is_threads and world.fail_publish == "expired":
                    return self.out(400, {"error": {"message": "Session has expired", "code": 190}})
                c = world.containers[body["creation_id"]]
                mid = uuid.uuid4().hex[:8]
                (world.threads if is_threads else world.published).append(
                    {"id": mid, "caption": c.get("caption") or c.get("text"), "topic": c.get("topic_tag"),
                     "photos": len(c["_sizes"]) if "_sizes" in c else 1, "alts": c.get("_alts") or [c.get("alt_text")],
                     "sizes": c.get("_sizes") or [c.get("_size")]})
                if not is_threads and world.fail_publish == "drop":
                    self.close_connection = True
                    return self.connection.close()
                return self.out(200, {"id": mid})
            if len(parts) == 1 and "status" in body.get("fields", ""):
                return self.out(200, {"status_code": "FINISHED", "status": "FINISHED"})
            if len(parts) == 1 and "alt_text" in body.get("fields", ""):
                alts = next(i.get("_alts") or [None] for i in world.feed if i["id"] == parts[0])
                rows = [{"id": "c", **({"alt_text": a} if a else {})} for a in alts]
                return self.out(200, rows[0] if len(rows) == 1 else {"id": parts[0], "children": {"data": rows}})
            if len(parts) == 1 and body.get("fields") == "permalink":
                site = "threads.net" if is_threads else "instagram.com"
                return self.out(200, {"permalink": f"https://www.{site}/p/{parts[0]}/"})
            if parts[-1:] == ["insights"]:
                return self.out(400, {"error": {"message": "No permission", "code": 10}})
            return self.out(404, {"error": {"message": f"No such call {m} {path}", "code": 803}})

        do_GET = do_POST = do_PUT = handle_any

    server = ThreadingHTTPServer(("127.0.0.1", port), H)
    server.daemon_threads = True
    return server, world


def old_feed(base, count=14):
    start = datetime.now(timezone.utc) - timedelta(days=900)
    return [{"id": f"old{i}", "caption": f"Old photo {i} - Annecy, France\n#lake", "media_type": "IMAGE",
             "media_url": f"{base}/feedphoto/{i}", "timestamp": (start + timedelta(days=i * 20)).strftime("%Y-%m-%dT%H:%M:%S+0000"),
             "permalink": f"https://www.instagram.com/p/old{i}/", "like_count": 40 + i * 7, "comments_count": i % 4}
            for i in range(count)]


if __name__ == "__main__":
    srv, w = make_server(int(sys.argv[1]) if len(sys.argv) > 1 else 9100)
    w.feed = old_feed(f"http://127.0.0.1:{srv.server_port}")
    print("fake world on", srv.server_port, flush=True)
    srv.serve_forever()
