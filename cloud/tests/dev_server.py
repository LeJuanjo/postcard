"""The online half on this machine, talking to the stand-in world: python -m tests.dev_server 9200 9100"""
import os
import sys
from http.server import ThreadingHTTPServer

port, world = int(sys.argv[1]), f"http://127.0.0.1:{sys.argv[2]}"
os.environ.update(ORGANIZER_GRAPH_HOST=world, ORGANIZER_INSTAGRAM_HOST=world, ORGANIZER_THREADS_HOST=world,
                  ORGANIZER_BLOB_API=f"{world}/blob", IG_ACCESS_TOKEN="EAAtest", CRON_SECRET="cron-secret", APP_KEY="app-key",
                  BLOB_READ_WRITE_TOKEN="vercel_blob_rw_store_x", THREADS_APP_ID="1", THREADS_APP_SECRET="2")

from organizer import api, threads  # noqa: E402
from organizer.server import Handler  # noqa: E402
from organizer.store import Store  # noqa: E402

api.Instagram.wait_until_ready.__defaults__ = (300, 0, lambda s: None)
threads.Threads.wait_until_ready.__defaults__ = (240, 0, lambda s: None)
threads.save_token(Store(os.environ["DATABASE_URL"]), "cron-secret", {"token": "t", "user_id": "178", "username": "demo.photography", "refreshed_at": "2099-01-01T00:00:00+00:00"})
print("cloud on", port, flush=True)
ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
