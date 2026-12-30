"""Decide what goes out now, and publish it exactly once.

Order of business on every run:
1. An approved post that is due.
2. Otherwise, on a posting day whose slot has passed and that is still empty: the fallback, a
   remix or a repost, taking turns.

While posting is off the same decisions are made and logged, but nothing is sent to Instagram.
"""
from __future__ import annotations

import random
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

from . import reposts
from . import threads as threads_mod
from .api import InstagramError
from .containers import ACCESS_ERRORS, RETRYABLE_SUBCODES, make_container
from .store import Store, utc_iso

DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
MAX_ATTEMPTS = 5
MAX_CAPTION = 2200
UNCLEAR_AFTER = timedelta(minutes=15)
DEFAULTS = {
    "timezone": "Europe/Paris",
    "slots": [{"day": d, "time": "09:00"} for d in ("mon", "wed", "fri", "sat")],
    "maxPerDay": 1,
    "publishing": "test",
    "fallback": {"enabled": True, "minAgeDays": 180, "maxPerPhoto": 2, "minDaysBetween": 180},
    "threads": {"enabled": True, "topicTag": "Photographers of Threads"},
}


def load_settings(store: Store) -> dict:
    row = store.get("settings", "main")
    body = row["body"] if row else {}
    merged = {**DEFAULTS, **body}
    for section in ("fallback", "threads"):
        merged[section] = {**DEFAULTS[section], **(body.get(section) or {})}
    return merged


def local(stamp: str, tz: ZoneInfo) -> datetime:
    """A post's 'YYYY-MM-DDTHH:MM' is wall-clock time in the account's time zone."""
    return datetime.fromisoformat(stamp).replace(tzinfo=tz)


def _instant(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def full_caption(post: dict) -> str:
    text = (post.get("caption") or "").strip()
    tags = " ".join(post.get("hashtags") or [])
    return f"{text}\n\n{tags}".strip() if tags else text


class Publisher:
    def __init__(self, store: Store, host, now: datetime, *, ig=None, threads=None, log=None, rng=random,
                 download=None, connect=None):
        """`connect` returns (instagram, photo storage, threads) and is only called when something
        is really about to go out: most runs find nothing to do and should cost nothing."""
        self.store, self.host, self.ig, self.threads, self.rng = store, host, ig, threads, rng
        self.download, self._connect = download, connect
        self.settings = load_settings(store)
        self.tz = ZoneInfo(self.settings["timezone"])
        self.now = now.astimezone(self.tz)
        self.today = self.now.date()
        self.lines: list[str] = []
        self._log = log
        self.live = self.settings["publishing"] == "live"

    def _ready(self) -> None:
        if self._connect:
            (self.ig, self.host, self.threads), self._connect = self._connect(), None

    def log(self, message: str) -> None:
        self.lines.append(message)
        if self._log:
            self._log(message)

    # ---- what has happened today -------------------------------------------------------

    def _tidy(self, posts: list[dict]) -> None:
        """A run that died between 'send' and 'done' leaves a post in 'publishing'. Nobody knows
        whether it went out, so it is never retried: the owner checks and settles it."""
        for post in posts:
            if post["status"] == "publishing" and self.now - _instant(post["attemptedAt"]) > UNCLEAR_AFTER:
                self.store.patch("post", post["id"], {"status": "unclear", "error": "Sent to Instagram, but no answer came back."})
                post["status"] = "unclear"

    def _sent_today(self, posts: list[dict]) -> int:
        count = 0
        for post in posts:
            stamp = post.get("postedAt") or post.get("attemptedAt")
            if post["status"] in ("posted", "publishing", "unclear") and stamp:
                count += _instant(stamp).astimezone(self.tz).date() == self.today
        return count

    def _is_due(self, post: dict) -> bool:
        """A post left over from an earlier day goes out at its own time of day, not at midnight."""
        at = local(post["scheduledAt"], self.tz)
        return at <= self.now and (at.date() == self.today or self.now.strftime("%H:%M") >= post["scheduledAt"][11:16])

    # ---- the run -------------------------------------------------------------------------

    def run(self) -> dict:
        posts = self.store.bodies("post")
        self._tidy(posts)
        due = sorted((p for p in posts if p["status"] == "approved" and p.get("scheduledAt") and self._is_due(p)), key=lambda p: p["scheduledAt"])
        ready = [p for p in due if is_ready(p)]
        for post in due:
            if needs_text(post):
                self.log(f"'{title(post)}' is due, but it has no text yet. It goes out once tonight's captions are in.")
            elif not post.get("images"):
                self.log(f"'{title(post)}' is due, but its photos are not uploaded yet. Open the app on the computer that has them.")
        if self._sent_today(posts) >= self.settings["maxPerDay"]:
            return {"action": "none", "reason": "Today's post is already out."}
        if ready:
            return self.publish(ready[0])
        return self._fallback(posts)

    # ---- the owner's posts ---------------------------------------------------------------

    def publish(self, post: dict) -> dict:
        kind = post.get("origin") or "new"
        if not self.live:
            self.log(f"Posting is off, otherwise this post would go out now: '{title(post)}' ({len(post['images'])} photo(s)).")
            return {"action": "test", "post": post["id"]}
        self._ready()
        caption, alts = full_caption(post), [(post.get("alts") or {}).get(p) for p in post["photoIds"]]
        # Stage 1: Instagram fetches the photos. Nothing is public yet; safe to retry.
        try:
            container = make_container(self.ig, post["images"], caption, alts)
        except requests.RequestException as exc:
            self.log(f"Will retry '{title(post)}': network problem ({type(exc).__name__}).")
            return {"action": "retry", "post": post["id"], "error": "Network problem. It will be tried again."}
        except InstagramError as exc:
            return self._refused(post, exc, transient=exc.transient)

        # Stage 2: the point of no return. Fails if the post was edited or taken meanwhile.
        locked = self.store.patch("post", post["id"], {"status": "publishing", "attemptedAt": utc_iso(self.now)},
                                  if_rev=post["_rev"], if_status="approved")
        if not locked:
            self.log(f"'{title(post)}' changed while it was being prepared; the next run picks it up.")
            return {"action": "retry", "post": post["id"], "error": "The post changed while it was being prepared. Try again."}
        try:
            media_id = self.ig.publish(container)
        except (requests.RequestException, InstagramError) as exc:
            if isinstance(exc, InstagramError) and not exc.transient and (exc.status or 0) < 500:
                self.store.patch("post", post["id"], {"status": "approved", "attemptedAt": None})
                return self._refused(post, exc, transient=exc.subcode in RETRYABLE_SUBCODES)
            message = "Sent to Instagram, but no answer came back. Check your profile."
            self.store.patch("post", post["id"], {"status": "unclear", "error": message})
            self.log(f"UNCLEAR '{title(post)}': {message}")
            return {"action": "unclear", "post": post["id"], "error": message}

        done = {"status": "posted", "mediaId": media_id, "postedAt": utc_iso(self.now), "error": None}
        self.store.patch("post", post["id"], done)  # recorded first: everything below is optional
        try:
            done["permalink"] = self.ig.permalink(media_id)
        except Exception:
            pass
        self.log(f"Posted '{title(post)}' {done.get('permalink') or ''}".strip())
        if self.threads is not None:
            text, tag = threads_mod.text_for_post({"threads_text": post.get("threadsText"), "caption": caption})
            done["threads"] = threads_mod.crosspost(self.threads, self.host, f"organizer/state/{post['id']}",
                                                    post["images"], text, tag, self.log, alts=alts)
        else:
            done["threads"] = {"status": "off"}
        done["images"] = []
        self.store.patch("post", post["id"], done)
        self._after(post, kind, done)
        return {"action": "posted", "post": post["id"], "permalink": done.get("permalink"), "threads": done["threads"].get("status")}

    def _refused(self, post: dict, exc: InstagramError, transient: bool) -> dict:
        access = exc.code in ACCESS_ERRORS
        attempts = (post.get("attempts") or 0) + (not access)
        if access or (transient and attempts < MAX_ATTEMPTS):
            self.store.patch("post", post["id"], {"attempts": attempts, "error": str(exc)}, if_status="approved")
            self.log(f"Will retry '{title(post)}': {exc}")
            return {"action": "retry", "post": post["id"], "error": str(exc)}
        self.store.patch("post", post["id"], {"status": "failed", "error": str(exc)})
        self.log(f"FAILED '{title(post)}': {exc}")
        return {"action": "failed", "post": post["id"], "error": str(exc)}

    def _after(self, post: dict, kind: str, done: dict) -> None:
        """Bookkeeping once a post is live. Problems here never change the outcome."""
        day, link = self.today.isoformat(), done.get("permalink") or done["mediaId"]
        photos = {p["id"]: p for p in self.store.bodies("photo")}
        originals = set()
        for photo_id in post["photoIds"]:
            photo = photos.get(photo_id)
            if not photo:
                continue
            extra = {}
            if kind == "new" and not photo.get("firstPosted"):
                extra = {"firstPosted": day, "sourceMediaId": done["mediaId"]}
            elif photo.get("sourceMediaId"):
                originals.add(photo["sourceMediaId"])
            self.store.record_use(photo_id, {"date": day, "kind": "remix" if kind == "remix" else "original", "post": link}, extra)
        try:
            self.host.delete(post["images"])
            if kind == "remix":  # whole-post reposts must know these photos were just used
                for original in originals:
                    self.host.put(f"{reposts.PREFIX}/remixed/{original}__{day}", b"1", "text/plain")
        except Exception as exc:
            self.log(f"Tidying up after the post was not complete: {exc}")

    # ---- the fallback ----------------------------------------------------------------------

    def _fallback(self, posts: list[dict]) -> dict:
        day = self.today.isoformat()
        slots = [s for s in self.settings["slots"] if s["day"] == DAYS[self.today.weekday()]]
        if not slots or not self.settings["fallback"]["enabled"]:
            return {"action": "none", "reason": "Nothing is due."}
        if self.now < min(local(f"{day}T{s['time']}", self.tz) for s in slots):
            return {"action": "none", "reason": "Today's slot has not come yet."}
        if any(p["status"] == "approved" and p.get("scheduledAt")
               and (p["scheduledAt"][:10] == day or (p["scheduledAt"][:10] < day and is_ready(p))) for p in posts):
            return {"action": "none", "reason": "An approved post is still coming today."}
        if any(s["id"] == day for s in self.store.bodies("skip")):
            return {"action": "none", "reason": "You chose to skip today."}
        fillers = sorted((p for p in posts if p.get("origin") in ("remix", "repost") and p["status"] in ("posted", "unclear")),
                         key=lambda p: p.get("postedAt") or p.get("attemptedAt") or "")
        order = ["repost", "remix"] if fillers and fillers[-1]["origin"] == "remix" else ["remix", "repost"]
        for kind in order:
            result = self._remix(posts) if kind == "remix" else self._repost()
            if result:
                return result
        self.log("Today's slot is free, but no remix or repost is available.")
        return {"action": "none", "reason": "No remix or repost is available."}

    def _remix(self, posts: list[dict]) -> dict | None:
        photos = {p["id"]: p for p in self.store.bodies("photo")}
        reserves = sorted((p for p in posts if p["status"] == "reserve" and is_ready(p)), key=lambda p: p.get("createdAt") or "")
        for post in reserves:
            if not all(self._reusable(photos.get(pid)) for pid in post["photoIds"]):
                continue  # one of its photos went out some other way since
            stamp = {"status": "approved", "scheduledAt": self.now.strftime("%Y-%m-%dT%H:%M")}
            if not self.live:
                self.log(f"Posting is off, otherwise this remix would go out now: '{title(post)}' ({len(post['images'])} photos).")
                return {"action": "test", "post": post["id"]}
            row = self.store.patch("post", post["id"], stamp, if_rev=post["_rev"], if_status="reserve")
            if row:
                return self.publish({**row["body"], "id": post["id"], "_rev": row["rev"]})
        return None

    def _reusable(self, photo: dict | None) -> bool:
        if not photo or not photo.get("firstPosted"):
            return False
        rules, uses = self.settings["fallback"], photo.get("uses") or []
        last = max([photo["firstPosted"]] + [u["date"] for u in uses])
        return ((self.today - date.fromisoformat(photo["firstPosted"])).days >= rules["minAgeDays"]
                and sum(u["kind"] != "original" for u in uses) < rules["maxPerPhoto"]
                and (self.today - date.fromisoformat(last)).days >= rules["minDaysBetween"])

    def _alts_of(self, original: str, count: int) -> list[str | None]:
        """Photo descriptions for a repost: the owner's own first, then what Instagram has."""
        alts: list[str | None] = [None] * count
        own = next((p for p in self.store.bodies("post") if p.get("mediaId") == original and p.get("origin") != "repost"), None)
        if own and len(own["photoIds"]) == count:
            alts = [(own.get("alts") or {}).get(pid) or None for pid in own["photoIds"]]
        for photo in self.store.bodies("photo"):
            if photo.get("sourceMediaId") == original and photo.get("alt"):
                slide = 0 if count == 1 else photo.get("sourceIndex")
                if slide is not None and slide < count:
                    alts[slide] = alts[slide] or photo["alt"]
        if not all(alts):
            try:
                there = self.ig.media_alts(original)
                if len(there) == count:
                    alts = [a or b for a, b in zip(alts, there)]
            except (InstagramError, requests.RequestException) as exc:
                self.log(f"Could not read the old photo descriptions: {threads_mod.describe(exc)}")
        return alts

    def _repost(self) -> dict | None:
        rules = self.settings["fallback"]
        cfg = {"schedule": {"slots": [], "max_per_day": 1},
               "reposts": {"min_age_days": rules["minAgeDays"], "max_per_photo": rules["maxPerPhoto"],
                           "min_days_between": rules["minDaysBetween"]}}
        if not self.live:
            self.log("Posting is off, otherwise one of your best older posts would go out again now.")
            return {"action": "test"}
        # Looking through the whole profile is slow and uses up storage requests, so after a
        # look that found nothing the next one waits two hours.
        if not self.store.lease("repost", 7200, self.now):
            return None
        self._ready()
        try:
            result = reposts.maybe_repost(self.ig, self.host, [], cfg, self.now, ignore_day=True,
                                          download=self.download, log=self.log, rng=self.rng, threads=self.threads,
                                          describe=self._alts_of)
        except (InstagramError, requests.RequestException) as exc:
            self.log(f"Repost skipped for now: {threads_mod.describe(exc)}")
            return None
        if not result:
            return None
        self.store.release("repost")
        day, status = self.today.isoformat(), {"unknown": "unclear"}.get(result["status"], result["status"])
        used = [p for p in self.store.bodies("photo") if p.get("sourceMediaId") == result["original"]]
        post_id = f"repost-{day}"
        body = {"origin": "repost", "status": status, "photoIds": [p["id"] for p in used], "caption": result["caption"],
                "hashtags": [], "scheduledAt": self.now.strftime("%Y-%m-%dT%H:%M"), "createdAt": utc_iso(self.now),
                "originalLink": result.get("original_link"), "permalink": result.get("permalink"),
                "mediaId": result.get("media_id"), "threads": result.get("threads"),
                "postedAt" if status == "posted" else "attemptedAt": utc_iso(self.now)}
        self.store.put("post", post_id, body)
        if status == "posted":
            for photo in used:
                self.store.record_use(photo["id"], {"date": day, "kind": "repost", "post": result.get("permalink") or result["media_id"]})
        return {"action": status, "post": post_id, "permalink": result.get("permalink")}


def needs_text(post: dict) -> bool:
    return not (post.get("caption") or "").strip()


def is_ready(post: dict) -> bool:
    return bool(post.get("images")) and not needs_text(post)


def title(post: dict) -> str:
    first = next((line for line in (post.get("caption") or "").splitlines() if line.strip()), "")
    return (first or post.get("place") or "Untitled post")[:60]


def feed_for_import(ig) -> list[dict]:
    """Older photo posts, for the library: link, date, caption and photo addresses."""
    rows = []
    for item in ig.list_media():
        urls = reposts.image_urls(item)
        if urls and not (item.get("caption") or "").lstrip().lower().startswith(reposts.TAG):
            rows.append({"id": item["id"], "date": item["timestamp"][:10], "permalink": item.get("permalink"),
                         "caption": item.get("caption") or "", "urls": urls,
                         "likes": item.get("like_count", 0), "comments": item.get("comments_count", 0)})
    return rows


