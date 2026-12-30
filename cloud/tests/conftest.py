"""Tests run against a real Postgres (TEST_DATABASE_URL) and a stand-in Instagram over HTTP."""
import os
import threading
from http.server import ThreadingHTTPServer

import pytest

from tests.fake_world import make_server

server, WORLD = make_server()
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{server.server_port}"
os.environ.update(ORGANIZER_GRAPH_HOST=BASE, ORGANIZER_INSTAGRAM_HOST=BASE, ORGANIZER_THREADS_HOST=BASE,
                  ORGANIZER_BLOB_API=f"{BASE}/blob", IG_ACCESS_TOKEN="EAAtest", CRON_SECRET="cron-secret",
                  APP_KEY="app-key", BLOB_READ_WRITE_TOKEN="vercel_blob_rw_store_x",
                  THREADS_APP_ID="1", THREADS_APP_SECRET="2",
                  DATABASE_URL=os.environ.get("TEST_DATABASE_URL", "postgresql://postgres@127.0.0.1:5433/postgres"))

from organizer import api, threads  # noqa: E402
from organizer.hosting import BlobHost  # noqa: E402
from organizer.server import Handler  # noqa: E402
from organizer.store import Store  # noqa: E402

# Waiting for a container is instant here.
api.Instagram.wait_until_ready.__defaults__ = (300, 0, lambda s: None)
threads.Threads.wait_until_ready.__defaults__ = (240, 0, lambda s: None)


@pytest.fixture
def world():
    WORLD.reset()
    WORLD.base = BASE
    return WORLD


@pytest.fixture
def store(world):
    s = Store(os.environ["DATABASE_URL"])
    s.conn.execute("truncate organizer_docs, organizer_leases, organizer_log, organizer_values")
    yield s
    s.close()


@pytest.fixture
def host():
    return BlobHost(os.environ["BLOB_READ_WRITE_TOKEN"])


@pytest.fixture(scope="session")
def app():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{srv.server_port}"
