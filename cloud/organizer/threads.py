"""Threads: crosspost every Instagram post (new photos and reposts) to Threads.

Threads tokens last 60 days unless refreshed, and the cloud must keep one alive on its
own. The token therefore lives in the Blob store, encrypted with a key derived from the
Vercel project's CRON_SECRET (the store itself is public, so it is never kept readable):

    secrets/threads.bin    AES-GCM encrypted JSON: token, user_id, username, refreshed_at

Crossposting never affects the Instagram side. Each Threads attempt is recorded with a
lock taken before publishing, so a post can't go to Threads twice either:

    <prefix>/<id>.threads-lock    taken right before the publish call
    <prefix>/<id>.threads.json    {"status": "posted"|"failed", ...}

A lock without a result means the outcome is unknown; it is not retried.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone

import requests

from .hosting import HostingError

HOST = os.environ.get("ORGANIZER_THREADS_HOST", "https://graph.threads.net")
VERSION = "v1.0"
MAX_TEXT = 500
REFRESH_AFTER = timedelta(days=30)
STATE_MAX_AGE = 3600


class ThreadsError(Exception):
    def __init__(self, message: str, code=None, transient: bool = False, status: int | None = None):
        super().__init__(message)
        self.code, self.transient, self.status = code, transient, status


def describe(exc: Exception) -> str:
    """Error text that is safe to store or log: network errors from requests quote the full
    URL, and Threads URLs carry the access token, so only their type is kept."""
    if isinstance(exc, requests.RequestException):
        return f"network problem ({type(exc).__name__})"
    return str(exc)


# ---- text ------------------------------------------------------------------------------

def topic(value: str | None) -> str | None:
    """A valid Threads topic tag: 1-50 characters, no '.', '&' or spaces."""
    if not value:
        return None
    cleaned = re.sub(r"[^\w]", "", value.lstrip("#"))[:50]
    return cleaned or None


def fixed_topic(value: str | None) -> str | None:
    """The owner's fixed topic from config.toml, spaces kept (e.g. a community name):
    1-50 characters, no '.', '&' or '#'."""
    cleaned = re.sub(r"[.&#]", "", value or "").strip()[:50].strip()
    return cleaned or None


def first_hashtag(caption: str | None) -> str | None:
    match = re.search(r"#(\w+)", caption or "")
    return topic(match.group(1)) if match else None


def strip_hashtags(caption: str | None) -> str:
    """The caption without hashtags, tidied: Threads gets one topic instead of a tag list."""
    text = re.sub(r"(^|\s)#\w+", " ", caption or "")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
    text = "\n".join(lines)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def fit(text: str) -> str:
    text = text.strip()
    return text if len(text) <= MAX_TEXT else text[: MAX_TEXT - 1].rstrip() + "…"


def place_from_title(caption: str | None) -> str | None:
    """'Sky Fire - Chamonix, France 2024' -> 'Chamonix, France'. Old captions put the place
    after a dash in their first line; without that pattern there is no place."""
    first = next((line for line in strip_hashtags(caption).splitlines() if line.strip()), "")
    # a dash with a space on at least one side ("Saint-Malo" stays one word)
    match = re.search(r"(?:\s[-–—]\s*|\s*[-–—]\s)(.+)$", first)
    if not match:
        return None
    place = re.sub(r"\s*\b(19|20)\d{2}\b\s*$", "", match.group(1)).strip(" ,.")
    return place if 2 <= len(place) <= 80 and re.search(r"[A-Za-zÀ-ɏ]", place) else None


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[^\W\d_]{3,}", (text or "").lower())}


def pick_location(results: list[dict], place: str) -> str | None:
    """The search result that clearly is `place`: its name, or its city plus country,
    must share words with the place we asked for. Anything else is not tagged."""
    wanted = _words(place)
    if not wanted:
        return None
    for row in results:
        name_hit = _words(row.get("name", "")) & wanted
        area_hit = _words(f"{row.get('city', '')} {row.get('country', '')}") & wanted
        if name_hit and (area_hit or len(name_hit) >= min(2, len(wanted))):
            return str(row["id"])
    return None


def text_for_post(post: dict) -> tuple[str, str | None]:
    """Text and topic for a queued post: the curator's Threads text, else the caption."""
    if post.get("threads_text"):
        return fit(post["threads_text"]), topic(post.get("threads_topic")) or first_hashtag(post.get("caption"))
    return fit(strip_hashtags(post.get("caption"))), first_hashtag(post.get("caption"))


def text_for_repost(original_caption: str | None) -> tuple[str, str | None]:
    """'[repost]' plus the first line of the original caption (usually its title)."""
    first_line = next((line for line in strip_hashtags(original_caption).splitlines() if line.strip()), "")
    return fit(f"[repost] {first_line}".strip()), first_hashtag(original_caption)


# ---- API client ------------------------------------------------------------------------

class Threads:
    def __init__(self, token: str, user_id: str, session: requests.Session | None = None, timeout: float = 60):
        self.token, self.user_id = token, str(user_id)
        self.location_tags = True  # the cloud sets this from config.toml [threads] location_tags
        self.fixed_topic = None  # config.toml [threads] topic_tag: used for every post when set
        self.session = session or requests.Session()
        self.timeout = timeout

    @staticmethod
    def _check(response) -> dict:
        try:
            body = response.json()
        except ValueError:
            body = {}
        err = body.get("error") if isinstance(body.get("error"), dict) else None
        if response.status_code >= 400 or err or "error_message" in body:
            err = err or body
            message = err.get("error_user_msg") or err.get("message") or err.get("error_message") or f"HTTP {response.status_code}"
            raise ThreadsError(message, code=err.get("code"),
                               transient=bool(err.get("is_transient")) or response.status_code >= 500,
                               status=response.status_code)
        return body

    def _call(self, method: str, path: str, **params) -> dict:
        params["access_token"] = self.token
        url = f"{HOST}/{VERSION}/{path}"
        if method == "GET":
            response = self.session.request("GET", url, params=params, timeout=self.timeout)
        else:
            response = self.session.request("POST", url, data=params, timeout=self.timeout)
        return self._check(response)

    def me(self) -> dict:
        return self._call("GET", "me", fields="id,username")

    def publishing_limit(self) -> dict:
        """Only answers when the token may post."""
        return self._call("GET", f"{self.user_id}/threads_publishing_limit", fields="quota_usage")

    def search_location(self, place: str) -> list[dict]:
        fields = "id,name,city,country"
        try:
            return self._call("GET", "location_search", q=place, fields=fields).get("data", [])
        except ThreadsError as exc:
            if exc.code == 100:  # the reference names the parameter 'query' instead of 'q'
                return self._call("GET", "location_search", query=place, fields=fields).get("data", [])
            raise

    def create_image(self, image_url: str, text: str | None = None, topic_tag: str | None = None,
                     carousel_item: bool = False, location_id: str | None = None, alt_text: str | None = None) -> str:
        params = {"media_type": "IMAGE", "image_url": image_url}
        if alt_text:
            params["alt_text"] = alt_text[:1000]
        if carousel_item:
            params["is_carousel_item"] = "true"
        else:
            if text:
                params["text"] = text
            if topic_tag:
                params["topic_tag"] = topic_tag
            if location_id:
                params["location_id"] = location_id
        return self._call("POST", f"{self.user_id}/threads", **params)["id"]

    def create_carousel(self, children: list[str], text: str | None = None, topic_tag: str | None = None,
                        location_id: str | None = None) -> str:
        params = {"media_type": "CAROUSEL", "children": ",".join(children)}
        if text:
            params["text"] = text
        if topic_tag:
            params["topic_tag"] = topic_tag
        if location_id:
            params["location_id"] = location_id
        return self._call("POST", f"{self.user_id}/threads", **params)["id"]

    def wait_until_ready(self, container_id: str, timeout: float = 240, interval: float = 5, sleep=time.sleep) -> None:
        waited = 0.0
        while True:
            info = self._call("GET", container_id, fields="status,error_message")
            status = info.get("status")
            if status == "FINISHED":
                return
            if status in ("ERROR", "EXPIRED"):
                raise ThreadsError(f"Threads could not process the photo ({status}: {info.get('error_message', '')})")
            if waited >= timeout:
                raise ThreadsError("Threads took too long to process the photo", transient=True)
            sleep(interval)
            waited += interval

    def publish(self, creation_id: str) -> str:
        return self._call("POST", f"{self.user_id}/threads_publish", creation_id=creation_id)["id"]

    def permalink(self, media_id: str) -> str | None:
        return self._call("GET", media_id, fields="permalink").get("permalink")

    def refresh(self) -> dict:
        response = self.session.get(f"{HOST}/refresh_access_token", timeout=self.timeout,
                                    params={"grant_type": "th_refresh_token", "access_token": self.token})
        return self._check(response)


def exchange_code(app_id: str, app_secret: str, redirect_uri: str, code: str, session=None) -> dict:
    """Login code -> long-lived token. Returns {access_token, user_id, expires_in}."""
    session = session or requests.Session()
    short = Threads._check(session.post(f"{HOST}/oauth/access_token", timeout=60, data={
        "client_id": app_id, "client_secret": app_secret, "grant_type": "authorization_code",
        "redirect_uri": redirect_uri, "code": code}))
    long = Threads._check(session.get(f"{HOST}/access_token", timeout=60, params={
        "grant_type": "th_exchange_token", "client_secret": app_secret, "access_token": short["access_token"]}))
    return {"access_token": long["access_token"], "user_id": str(short["user_id"]),
            "expires_in": long.get("expires_in")}


def authorize_url(app_id: str, redirect_uri: str, state: str) -> str:
    from urllib.parse import urlencode
    return "https://threads.net/oauth/authorize?" + urlencode({
        "client_id": app_id, "redirect_uri": redirect_uri, "response_type": "code", "state": state,
        "scope": "threads_basic,threads_content_publish"})


# ---- login state (stops anyone else from completing the connect flow) -----------------

def make_state(secret: str, now: float | None = None) -> str:
    stamp = str(int(now if now is not None else time.time()))
    sig = hmac.new(secret.encode(), stamp.encode(), hashlib.sha256).hexdigest()[:32]
    return f"{stamp}.{sig}"


def check_state(secret: str, state: str, now: float | None = None) -> bool:
    stamp, _, sig = (state or "").partition(".")
    if not stamp.isdigit():
        return False
    expected = hmac.new(secret.encode(), stamp.encode(), hashlib.sha256).hexdigest()[:32]
    age = (now if now is not None else time.time()) - int(stamp)
    return hmac.compare_digest(sig, expected) and 0 <= age <= STATE_MAX_AGE


# ---- encrypted token storage -----------------------------------------------------------

def _key(secret: str) -> bytes:
    return hashlib.sha256(b"igpost-threads-vault:" + secret.encode()).digest()


def seal(secret: str, data: dict) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    nonce = os.urandom(12)
    return base64.b64encode(nonce + AESGCM(_key(secret)).encrypt(nonce, json.dumps(data).encode(), None))


def unseal(secret: str, blob: bytes) -> dict:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = base64.b64decode(blob)
    return json.loads(AESGCM(_key(secret)).decrypt(raw[:12], raw[12:], None))


def save_token(store, secret: str, data: dict) -> None:
    """Kept encrypted in the database, out of the documents the computers receive."""
    store.set_value("threads", seal(secret, data).decode("ascii"))


def load_token(store, secret: str) -> dict | None:
    stored = store.get_value("threads")
    return unseal(secret, stored.encode()) if stored else None


def connect(store, secret: str, now: datetime | None = None, log=print, session=None) -> "Threads | None":
    """The Threads client for the stored account, refreshing its token when due."""
    stored = load_token(store, secret)
    if not stored:
        return None
    client = Threads(stored["token"], stored["user_id"], session=session)
    now = now or datetime.now(timezone.utc)
    refreshed = datetime.fromisoformat(stored["refreshed_at"])
    if now - refreshed >= REFRESH_AFTER:
        try:
            fresh = client.refresh()
            client.token = fresh["access_token"]
            save_token(store, secret, {**stored, "token": fresh["access_token"], "refreshed_at": now.isoformat()})
            log("Threads token refreshed for another 60 days.")
        except (ThreadsError, HostingError, requests.RequestException) as exc:
            log(f"WARNING: could not refresh the Threads token: {describe(exc)}")
    return client


# ---- crossposting ----------------------------------------------------------------------

def find_location(threads: Threads, place: str | None, log=print) -> str | None:
    """Threads location id for a place name, or None (no match, no permission, any error)."""
    if not place or not getattr(threads, "location_tags", True):
        return None
    try:
        location_id = pick_location(threads.search_location(place), place)
    except (ThreadsError, requests.RequestException) as exc:
        log(f"Threads location search skipped: {describe(exc)}")
        return None
    if not location_id:
        log(f"No Threads location clearly matching '{place}'; posting without a location tag.")
    return location_id


def _container(threads: Threads, image_urls: list[str], text: str, topic_tag: str | None,
               location_id: str | None, alts: list | None = None) -> str:
    alts = list(alts or []) + [None] * len(image_urls)
    topic_tag = getattr(threads, "fixed_topic", None) or topic_tag
    if len(image_urls) == 1:
        return threads.create_image(image_urls[0], text=text, topic_tag=topic_tag, location_id=location_id, alt_text=alts[0])
    children = [threads.create_image(url, carousel_item=True, alt_text=alts[i]) for i, url in enumerate(image_urls[:20])]
    for child in children:
        threads.wait_until_ready(child)
    return threads.create_carousel(children, text=text, topic_tag=topic_tag, location_id=location_id)


def crosspost(threads: Threads, host, key: str, image_urls: list[str], text: str, topic_tag: str | None,
              log=print, place: str | None = None, alts: list | None = None) -> dict:
    """Publish one photo or carousel to Threads, tagged with `place` when Threads knows it.
    `key` is the marker prefix, e.g. 'queue/state/<id>' or 'reposts/threads/<day>'. Never raises."""
    location_id = find_location(threads, place, log)
    try:
        try:
            container = _container(threads, image_urls, text, topic_tag, location_id, alts)
        except ThreadsError as exc:
            extras = " and ".join(n for n, on in (("location tag", location_id), ("photo descriptions", any(alts or []))) if on)
            if not extras or exc.transient or exc.code in (190, 10, 200):
                raise
            log(f"Threads refused the post ({describe(exc)}); trying again without the {extras}.")
            location_id = None
            container = _container(threads, image_urls, text, topic_tag, None)
        threads.wait_until_ready(container)
    except (ThreadsError, requests.RequestException) as exc:
        return _record(host, key, {"status": "failed", "error": f"Not posted to Threads: {describe(exc)}"}, log)
    try:
        host.put(f"{key}.threads-lock", b"1", "text/plain")
    except HostingError:
        log("Threads: another run is already publishing this post.")
        return {"status": "skipped"}
    try:
        media_id = threads.publish(container)
    except (ThreadsError, requests.RequestException) as exc:
        explicit = isinstance(exc, ThreadsError) and not exc.transient and (exc.status or 0) < 500
        if explicit:
            return _record(host, key, {"status": "failed", "error": f"Threads refused: {describe(exc)}"}, log)
        log(f"Threads: publish sent but outcome unknown ({describe(exc)}). Check the Threads profile.")
        return {"status": "unknown"}
    record = {"status": "posted", "media_id": media_id}
    if location_id:
        record["location"] = place
    try:
        record["permalink"] = threads.permalink(media_id)
    except Exception:
        pass
    return _record(host, key, record, log)


def _record(host, key: str, record: dict, log) -> dict:
    try:
        host.put(f"{key}.threads.json", json.dumps(record).encode(), "application/json")
    except Exception as exc:
        log(f"Threads: could not record the result: {describe(exc)}")
    if record["status"] == "posted":
        log(f"THREADS {record.get('permalink') or record.get('media_id')}")
    else:
        log(record.get("error", "Threads: not posted"))
    return record
