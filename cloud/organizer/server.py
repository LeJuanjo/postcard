"""The online half's HTTP interface. One function serves every path.

  GET  /api/run               called by Vercel's schedule: publish what is due
  GET  /api/status            what is connected, and the latest log lines
  POST /api/sync              exchange changes with a computer
  POST /api/upload?name=...   store one JPEG, returns its address
  POST /api/publish           {"id"}: publish an approved post right now
  POST /api/resolve           {"id", "outcome": "posted"|"retry"}: settle an unclear post
  POST /api/feed              older Instagram posts, for the library
  POST /api/instagram/token   {"token"}: check an Instagram access token and keep it, encrypted
  POST /api/threads/token     {"token"}: the same for Threads
  POST /api/threads/link      a login address for connecting Threads, when the project has a Threads app ID and secret
  GET  /api/threads/callback  where Threads sends you back after you approve

Everything except the callback needs a key: CRON_SECRET for /api/run, APP_KEY for the rest.
The callback only accepts a login that started from the app (a signed, one-hour state).
"""
from __future__ import annotations

import hashlib
import hmac
import html
import json
import os
import re
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

import psycopg
import requests

from . import threads as threads_mod
from .api import Instagram, InstagramError
from .hosting import BlobHost, HostingError
from .publisher import Publisher, feed_for_import, load_settings, needs_text
from .store import Store, utc_iso

CALLBACK_PATH = "/api/threads/callback"
MAX_BODY = 4_400_000  # Vercel refuses larger requests
RUN_SECONDS = 290
CODE = 4  # raised whenever the app needs a newer online half; the app's own copy is CLOUD_CODE in desktop/shared/alerts.ts


class Refused(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class NotYet(Refused):
    """Not connected yet: a step still to do, not something that broke."""

    def __init__(self, name: str):
        super().__init__(503, f"{name} is not connected yet.")


# What the owner reads when a part of the online half is missing, in the words of the app's setup guide.
KEYS = "The online half did not get its two keys. In the setup guide, do the step that hands them over again, then put it online again."
MISSING = {
    "APP_KEY": KEYS, "CRON_SECRET": KEYS,
    "DATABASE_URL": "The online half has no database yet. Do the database step of the setup guide, then put it online again.",
    "BLOB_READ_WRITE_TOKEN": "The online half has no photo storage yet. Do the two storage steps of the setup guide, then put it online again.",
}


def env(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise Refused(503, MISSING[name])
    return value


def database_url() -> str:
    return os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or env("DATABASE_URL")


def instagram_login(store: Store) -> dict:
    """The token pasted in the app, else the one in the Vercel project (IG_ACCESS_TOKEN). Tokens of the
    "Instagram login" kind end after 60 days, so those are renewed every 30 and the newest is kept, encrypted."""
    given, sealed = os.environ.get("IG_ACCESS_TOKEN", "").strip(), store.get_value("instagram")
    secret, now = env("CRON_SECRET"), datetime.now(timezone.utc)
    try:
        kept = threads_mod.unseal(secret, sealed.encode()) if sealed else {}
    except Exception:  # CRON_SECRET has changed
        kept = {}
    if kept.get("source") != "app":
        if not given:
            raise NotYet("Instagram")
        source = hashlib.sha256(given.encode()).hexdigest()
        if not given.startswith("IG"):
            return {"token": given}
        if kept.get("source") != source:
            kept = {"source": source, "token": given, "at": now.isoformat()}
            store.set_value("instagram", threads_mod.seal(secret, kept).decode("ascii"))
    if kept["token"].startswith("IG") and now - datetime.fromisoformat(kept["at"]) >= threads_mod.REFRESH_AFTER:
        try:
            kept |= {"token": Instagram(kept["token"]).refresh_token()["access_token"], "at": now.isoformat()}
            store.log("Instagram token renewed for another 60 days.")
            store.set_value("instagram", threads_mod.seal(secret, kept).decode("ascii"))
        except (InstagramError, requests.RequestException) as exc:
            store.log(f"WARNING: could not renew the Instagram token: {threads_mod.describe(exc)}")
    return kept


def only_account(ig: Instagram) -> str:
    accounts = ig.find_accounts()
    if not accounts:
        raise RuntimeError("This token works, but no Instagram account belongs to it. Add your account to your business portfolio, "
                           "then generate the token again and tick the account.")
    if len(accounts) > 1:
        raise RuntimeError(f"This token belongs to {len(accounts)} Instagram accounts. Generate it again and tick only the one to post to.")
    return accounts[0]["id"]


def instagram(store: Store) -> Instagram:
    login = instagram_login(store)
    ig = Instagram(login["token"], account=login.get("account") or os.environ.get("IG_USER_ID") or None)
    if not ig.account:
        ig.account = only_account(ig)
    return ig


def pasted(body: bytes, name: str) -> str:
    """The token someone pasted, or a hint when it is clearly one of the other texts on Meta's pages."""
    token = re.sub(r"\s+", "", str(json.loads(body)["token"])).strip("\"'")
    other = {"Instagram": ("TH",), "Threads": ("IG", "EA")}[name]
    if token.isdigit():
        raise Refused(400, "That is an ID, not the token. The token is a much longer text with letters and digits.")
    if re.fullmatch(r"[0-9a-f]{32}", token):
        raise Refused(400, "That is the app secret, not the token. Keep the secret to yourself, and copy the text that Meta shows after generating a token.")
    if token.startswith(other):
        raise Refused(400, f"That is a token for {'Threads' if name == 'Instagram' else 'Instagram'}. Paste it at that step instead.")
    if not re.fullmatch(r"[A-Za-z0-9_.|-]{5,2000}", token):
        raise Refused(400, "That doesn’t look like a token. Copy the whole text that Meta shows after generating it, and nothing else.")
    return token


def check_login(name: str, client, limit) -> str:
    """Does the token work, and may it post? Returns the account's name."""
    try:
        username = client.me().get("username")
        try:
            limit()
        except (InstagramError, threads_mod.ThreadsError) as exc:
            if exc.code == 10 or 200 <= (exc.code or 0) < 300:
                permission = "instagram_content_publish" if name == "Instagram" else "threads_content_publish"
                raise Refused(400, f"This token can read your account, but may not post. Add the permission {permission} in your Meta app, then generate the token again.")
    except (InstagramError, threads_mod.ThreadsError) as exc:
        if exc.code == 190:
            raise Refused(400, f"{name} doesn’t accept this token. Perhaps a part is missing, or it is an old one. Generate a new one and copy all of it.")
        raise RuntimeError(f"{name} says: {exc}")
    return username


def blob() -> BlobHost:
    return BlobHost(env("BLOB_READ_WRITE_TOKEN"))


def threads_client(settings: dict, store: Store, log):
    if not settings["threads"]["enabled"]:
        return None
    try:
        client = threads_mod.connect(store, env("CRON_SECRET"), log=log)
    except Exception as exc:  # Threads trouble must never stop Instagram posting
        log(f"Threads is unavailable: {threads_mod.describe(exc)}")
        return None
    if client is None:
        log("Threads is not connected; posting to Instagram only.")
        return None
    client.location_tags = False
    client.fixed_topic = threads_mod.fixed_topic(settings["threads"].get("topicTag"))
    return client


def publisher(store: Store) -> Publisher:
    settings = load_settings(store)

    def connect():
        return instagram(store), blob(), threads_client(settings, store, store.log)

    return Publisher(store, None, datetime.now(timezone.utc), connect=connect, log=store.log)


def exclusive(store: Store, action):
    if not store.lease("publish", RUN_SECONDS):
        raise Refused(409, "Another post is being published right now. Try again in a few minutes.")
    try:
        return action()
    finally:
        store.release("publish")


def publish_now(store: Store, post_id: str) -> dict:
    row = store.get("post", post_id)
    if not row or row["body"].get("deleted"):
        raise Refused(404, "This post is not online yet. Wait for it to finish uploading.")
    if needs_text(row["body"]):
        raise Refused(409, "This post has no caption yet.")
    if row["body"].get("status") != "approved" or not row["body"].get("images"):
        raise Refused(409, "Approve the post first, and wait for its photos to upload.")
    return exclusive(store, lambda: publisher(store).publish({**row["body"], "id": post_id, "_rev": row["rev"]}))


def resolve(store: Store, post_id: str, outcome: str) -> dict:
    row = store.get("post", post_id)
    if not row or row["body"].get("status") != "unclear" or outcome not in ("posted", "retry"):
        raise Refused(409, "This post has nothing to settle.")
    if outcome == "posted":
        fields = {"status": "posted", "postedAt": row["body"].get("attemptedAt") or utc_iso(), "error": None}
    elif row["body"].get("origin") == "repost":
        fields = {"status": "failed", "error": "The repost did not go out."}
    else:
        fields = {"status": "approved", "attemptedAt": None, "error": None}
    store.patch("post", post_id, fields, if_status="unclear")
    if outcome == "posted":
        day = fields["postedAt"][:10]
        kind = {"repost": "repost", "remix": "remix"}.get(row["body"].get("origin"), "original")
        for photo_id in row["body"].get("photoIds") or []:
            photo = store.get("photo", photo_id)
            first = {"firstPosted": day} if photo and kind == "original" and not photo["body"].get("firstPosted") else None
            store.record_use(photo_id, {"date": day, "kind": kind, "post": row["body"].get("permalink") or post_id}, first)
    return {"status": fields["status"]}


def status(store: Store) -> dict:
    """What works right now. `temporary` marks trouble that usually passes by itself."""
    settings = load_settings(store)
    report = {"publishing": settings["publishing"], "log": store.recent_log(), "lastRun": store.get_value("last_run"),
              "code": CODE, "threadsLogin": all(os.environ.get(f"THREADS_APP_{x}") for x in ("ID", "SECRET")),
              "instagram": {"connected": False}, "threads": {"connected": False}, "photos": {"connected": False}}
    try:
        report["instagram"] = {"connected": True, "username": instagram(store).me().get("username")}
    except NotYet:
        report["instagram"]["missing"] = True
    except (Refused, InstagramError, RuntimeError) as exc:
        report["instagram"].update(error=str(exc), temporary=bool(getattr(exc, "transient", False)))
    except requests.RequestException:
        report["instagram"].update(error="Instagram did not answer.", temporary=True)
    if os.environ.get("BLOB_READ_WRITE_TOKEN"):
        report["photos"] = {"connected": True}
    else:
        report["photos"]["error"] = MISSING["BLOB_READ_WRITE_TOKEN"]
    try:
        client = threads_mod.connect(store, env("CRON_SECRET"), log=store.log)
        if client:
            report["threads"] = {"connected": True, "username": client.me().get("username")}
        else:
            report["threads"]["missing"] = True
    except Refused as exc:
        report["threads"]["error"] = str(exc)
    except threads_mod.ThreadsError as exc:
        report["threads"].update(error=str(exc), temporary=exc.transient)
    except requests.RequestException:
        report["threads"].update(error="Threads did not answer.", temporary=True)
    except Exception:  # the stored login cannot be read with this CRON_SECRET
        report["threads"]["error"] = "Connect Threads again."
    return report


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self._serve("GET")

    def do_POST(self):
        self._serve("POST")

    def _serve(self, method: str):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if method == "GET" and url.path == CALLBACK_PATH:
            return self._threads_callback(query)
        store = None
        try:
            route = getattr(self, "route_" + method.lower() + url.path.removeprefix("/api").replace("/", "_"), None)
            if route is None or not url.path.startswith("/api/"):
                raise Refused(404, "Not found.")
            self._authorise("CRON_SECRET" if url.path == "/api/run" else "APP_KEY")
            body = self._body()
            store = Store(database_url())
            self._json(200, route(store, body, query))
        except Refused as exc:
            self._json(exc.status, {"error": str(exc)})
        except (KeyError, ValueError, TypeError) as exc:
            print(f"bad request: {type(exc).__name__}: {exc}")
            self._json(400, {"error": "The request could not be understood."})
        except psycopg.Error as exc:
            print(f"database: {type(exc).__name__}")
            self._json(503, {"error": "The database did not answer."})
        except (InstagramError, HostingError, RuntimeError) as exc:
            self._json(502, {"error": str(exc)})
        except requests.RequestException as exc:  # its text can hold a token, so it is not shown
            self._json(502, {"error": f"Network problem ({type(exc).__name__})."})
        finally:
            if store:
                store.close()

    # ---- routes ----------------------------------------------------------------------

    def route_get_run(self, store, body, query):
        if not store.lease("publish", RUN_SECONDS):
            return {"action": "none", "reason": "Another run is busy."}
        try:
            result = publisher(store).run()
        except Exception as exc:
            store.log(f"Run stopped: {threads_mod.describe(exc)}")
            raise
        finally:
            store.release("publish")
        store.set_value("last_run", utc_iso())  # lets the app notice when the schedule stops
        print(json.dumps(result))
        return result

    def route_get_status(self, store, body, query):
        return status(store)

    def route_post_sync(self, store, body, query):
        data = json.loads(body)
        answer = store.sync(data.get("changes", []), int(data.get("since", 0)))
        if unused := answer.pop("unused"):
            try:
                blob().delete(unused)
            except (Refused, HostingError, requests.RequestException):
                print(f"{len(unused)} replaced photo(s) could not be deleted")
        return answer

    def route_post_upload(self, store, body, query):
        name = (query.get("name") or [""])[0]
        if not re.fullmatch(r"(photos|posts)/[A-Za-z0-9_-]{1,80}(/\d{2})?", name):
            raise Refused(400, "Bad photo name.")
        if body[:3] != b"\xff\xd8\xff":
            raise Refused(400, "Only JPEG photos can be stored.")
        # The free storage plan allows 2,000 uploads a month and 1 GB, and locks for 30 days beyond
        # that. Backup copies of library photos stop well before; posts always go first.
        used = store.count(f"uploads-{datetime.now(timezone.utc):%Y-%m}")
        if name.startswith("photos/") and (used > 1200 or sum(bool(p.get("url")) for p in store.bodies("photo")) >= 900):
            raise Refused(429, "The free photo storage is nearly full, so this copy stays on the computer.")
        return {"url": blob().put(f"organizer/{name}.jpg", body, "image/jpeg", random_suffix=True)}

    def route_post_publish(self, store, body, query):
        return publish_now(store, str(json.loads(body)["id"]))

    def route_post_resolve(self, store, body, query):
        data = json.loads(body)
        return resolve(store, str(data["id"]), data["outcome"])

    def route_post_feed(self, store, body, query):
        return {"posts": feed_for_import(instagram(store))}

    def route_post_instagram_token(self, store, body, query):
        token = pasted(body, "Instagram")
        ig = Instagram(token)
        try:
            ig.account = ig.account or only_account(ig)
        except InstagramError as exc:
            if exc.code != 190:
                raise
            ig.account = "me"  # the check below says what is wrong
        username = check_login("Instagram", ig, ig.publishing_limit)
        login = {"source": "app", "token": token, "account": ig.account, "at": datetime.now(timezone.utc).isoformat()}
        store.set_value("instagram", threads_mod.seal(env("CRON_SECRET"), login).decode("ascii"))
        store.log(f"Instagram is connected as @{username}.")
        return {"username": username}

    def route_post_threads_token(self, store, body, query):
        token = pasted(body, "Threads")
        client = threads_mod.Threads(token, "me")
        username = check_login("Threads", client, client.publishing_limit)
        threads_mod.save_token(store, env("CRON_SECRET"), {"token": token, "user_id": str(client.me()["id"]), "username": username,
                                                           "refreshed_at": datetime.now(timezone.utc).isoformat()})
        store.log(f"Threads is connected as @{username}.")
        return {"username": username}

    def route_post_threads_link(self, store, body, query):
        app_id = os.environ.get("THREADS_APP_ID")
        if not app_id or not os.environ.get("THREADS_APP_SECRET"):
            raise Refused(409, "Paste a Threads token in the setup guide instead.")
        return {"url": threads_mod.authorize_url(app_id, self._redirect_uri(),
                                                 threads_mod.make_state(env("CRON_SECRET")))}

    # ---- Threads login ---------------------------------------------------------------

    def _redirect_uri(self) -> str:
        return os.environ.get("THREADS_REDIRECT_URI") or f"https://{self.headers.get('host')}{CALLBACK_PATH}"

    def _threads_callback(self, query):
        try:
            secret = env("CRON_SECRET")
            if query.get("error"):
                return self._page(400, "Threads login cancelled", query.get("error_description", query["error"])[0])
            if not threads_mod.check_state(secret, (query.get("state") or [""])[0]):
                return self._page(400, "This link has expired", "Start again from the app's settings.")
            code = (query.get("code") or [""])[0].removesuffix("#_")
            token = threads_mod.exchange_code(os.environ["THREADS_APP_ID"], os.environ["THREADS_APP_SECRET"], self._redirect_uri(), code)
            username = threads_mod.Threads(token["access_token"], token["user_id"]).me().get("username")
            vault = Store(database_url())
            try:
                threads_mod.save_token(vault, secret, {"token": token["access_token"], "user_id": token["user_id"], "username": username,
                                                       "refreshed_at": datetime.now(timezone.utc).isoformat()})
            finally:
                vault.close()
        except Exception as exc:
            return self._page(500, "Could not connect Threads", threads_mod.describe(exc))
        return self._page(200, "Threads is connected", f"Your posts will also go to @{username}. You can close this page.")

    # ---- plumbing --------------------------------------------------------------------

    def _authorise(self, name: str):
        expected = f"Bearer {env(name)}".encode()
        if not hmac.compare_digest((self.headers.get("authorization") or "").encode(), expected):
            raise Refused(401, "The key is not right.")

    def _body(self) -> bytes:
        length = int(self.headers.get("content-length") or 0)
        if length > MAX_BODY:
            raise Refused(413, "That is too large to send in one go.")
        return self.rfile.read(length) if length else b""

    def _json(self, code: int, data: dict):
        self._send(code, json.dumps(data, ensure_ascii=False, default=str).encode(), "application/json; charset=utf-8")

    def _page(self, code: int, heading: str, message: str):
        self._send(code, (f"<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                          f"<title>{html.escape(heading)}</title><body style='font:17px/1.5 system-ui;max-width:32rem;"
                          f"margin:20vh auto;padding:0 1.5rem'><h1 style='font-size:1.5rem'>{html.escape(heading)}</h1>"
                          f"<p>{html.escape(message)}</p>").encode(), "text/html; charset=utf-8")

    def _send(self, code: int, payload: bytes, content_type: str):
        self.send_response(code)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(payload)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(payload)
