"""Reposts: when a posting day has no new photo, republish an old one from the feed.

Source: the account's own past photo posts (single photos and photo-only carousels),
read through the API. The original caption is reused, prefixed with "[repost]".

The goal is reach, likes and followers, so photos are chosen by how well they did:

- Engagement = likes + 3 x comments (comments weigh more with Instagram's ranking).
- A post's score is its engagement divided by the median of the account's photo posts
  published within 60 days of it. This compares each photo with its own era, so old
  photos are not penalised for having been posted to fewer followers. 1.0 = typical,
  2.0 = twice as much engagement as usual at the time.
- When the token has the insights permission, the best `INSIGHT_FINALISTS` are re-ranked:
  half of the final score is the above, half is (saves + shares) per person reached,
  compared with the other finalists (damped for small counts, capped at 3x). Saves and shares are what Instagram rewards most
  with reach. Without the permission this step is skipped silently.
- Once a photo has been reposted (and the repost is a week old), the repost's own score
  replaces the original's: it shows how today's audience reacts. If a repost scored
  below `min_repost_score`, that photo is not reposted again.

Rules (all in config.toml under [reposts]):
- only posts at least `min_age_days` old count as "old";
- each original is reposted at most `max_per_photo` times, and never twice within
  `min_days_between` days;
- among what is left, one of the `pool_size` best-scoring photos is picked at random,
  weighted by score, so the feed does not become predictable;
- posts whose caption starts with "[repost]" are never reposted themselves.

Tracking lives in the Blob store, next to the queue, using names only (no overwrites):

    reposts/days/<YYYY-MM-DD>          lock: at most one repost per local day
    reposts/uses/<original id>__<day>  which original was used that day
    reposts/result/<day>.posted.json   media id and link of the repost
    reposts/result/<day>.failed.json   Instagram refused; that use does not count
    reposts/links/<original>__<repost media id>   which post on Instagram is the repost
    reposts/img/...                    temporary copies of the photos while publishing

A use without a result means the outcome is unknown. It counts as used, so in doubt a
photo is reposted less often, never more.
"""
from __future__ import annotations

import json
import random
import statistics
from datetime import datetime, timedelta

import requests

from .api import InstagramError
from .containers import make_container
from .hosting import HostingError
from . import threads as threads_mod

PREFIX = "reposts"
TAG = "[repost]"
MAX_CAPTION = 2200
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
DEFAULTS = {"enabled": True, "min_age_days": 180, "max_per_photo": 2, "min_days_between": 180,
            "pool_size": 20, "min_repost_score": 0.8, "carousel_bonus": 1.3}
COMMENT_WEIGHT = 3
NEIGHBOUR_DAYS = 60
SETTLE_DAYS = 7  # a repost's likes are only trusted once it is this old
INSIGHT_FINALISTS = 40
NO_PERMISSION = 10
PRIOR_REACH = 100     # damping for small save/share counts, in "people reached"
MAX_RATE_SCORE = 3.0  # saves/shares can at most triple a photo's share of the score


def settings(cfg: dict) -> dict:
    return {**DEFAULTS, **cfg.get("reposts", {})}


def slot_days(cfg: dict) -> set[int]:
    return {DAYS.index(spec.split()[0].lower()) for spec in cfg["schedule"]["slots"]}


def _when(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00").replace("+0000", "+00:00"))


def image_urls(item: dict) -> list[str] | None:
    """Photo URLs of a feed post, or None if it is not a photo post (videos, mixed carousels)."""
    if item.get("media_type") == "IMAGE":
        return [item["media_url"]] if item.get("media_url") else None
    if item.get("media_type") == "CAROUSEL_ALBUM":
        children = item.get("children", {}).get("data", [])
        if children and all(c.get("media_type") == "IMAGE" and c.get("media_url") for c in children):
            return [c["media_url"] for c in children][:20]
    return None


def repost_caption(original: str | None) -> str:
    text = (original or "").strip()
    room = MAX_CAPTION - len(TAG) - 1
    return f"{TAG} {text[:room]}".strip()


# ---- ledger --------------------------------------------------------------------------

def load_ledger(host) -> dict:
    """{'uses': {original_id: [day, ...]}, 'days': {day: lock_url}, 'results': {day: {...}},
    'links': {original_id: [repost media id, ...]}}"""
    uses: dict[str, list[str]] = {}
    links: dict[str, list[str]] = {}
    remixed: dict[str, list[str]] = {}
    days: dict[str, str] = {}
    results: dict[str, dict] = {}
    for blob in host.list(f"{PREFIX}/"):
        parts = blob["pathname"].split("/")
        if len(parts) != 3:
            continue
        kind, name = parts[1], parts[2]
        if kind == "days":
            days[name] = blob["url"]
        elif kind == "uses" and "__" in name:
            original, day = name.rsplit("__", 1)
            uses.setdefault(original, []).append(day)
        elif kind == "remixed" and "__" in name:  # written by the PC when a remix went out
            original, day = name.rsplit("__", 1)
            remixed.setdefault(original, []).append(day)
        elif kind == "links" and "__" in name:
            original, repost_id = name.rsplit("__", 1)
            links.setdefault(original, []).append(repost_id)
        elif kind == "result":
            day, _, outcome = name.partition(".")
            results[day] = {"outcome": outcome.removesuffix(".json"), "url": blob["url"]}
    failed_days = {d for d, r in results.items() if r["outcome"] == "failed"}
    uses = {o: sorted(d for d in ds if d not in failed_days) for o, ds in uses.items()}
    return {"uses": {o: ds for o, ds in uses.items() if ds}, "days": days, "results": results, "links": links,
            "remixed": {o: sorted(ds) for o, ds in remixed.items()}}


def history(host) -> list[dict]:
    """Every repost so far, for display: [{day, original, outcome, permalink}]."""
    ledger = load_ledger(host)
    by_day = {day: original for original, ds in ledger["uses"].items() for day in ds}
    rows = []
    for day in sorted(set(ledger["days"]) | set(by_day)):
        result = ledger["results"].get(day, {})
        row = {"day": day, "original": by_day.get(day), "outcome": result.get("outcome", "unknown")}
        if result.get("outcome") == "posted":
            try:
                row["permalink"] = json.loads(host.fetch(result["url"])).get("permalink")
            except Exception:
                pass
        rows.append(row)
    return rows


# ---- choosing ------------------------------------------------------------------------

def engagement(item: dict) -> int:
    return item.get("like_count", 0) + COMMENT_WEIGHT * item.get("comments_count", 0)


def relative_scores(items: list[dict]) -> dict[str, float]:
    """Each photo post's engagement relative to the account's typical post at the time."""
    photos = sorted((i for i in items if image_urls(i)), key=lambda i: i["timestamp"])
    if not photos:
        return {}
    overall = statistics.median(engagement(i) for i in photos) or 1
    stamps = [_when(i["timestamp"]) for i in photos]
    window = timedelta(days=NEIGHBOUR_DAYS)
    scores = {}
    for idx, item in enumerate(photos):
        around = [engagement(o) for j, o in enumerate(photos)
                  if j != idx and abs(stamps[j] - stamps[idx]) <= window]
        typical = statistics.median(around) if len(around) >= 5 else overall
        scores[item["id"]] = round(engagement(item) / max(typical, 1), 2)
    return scores


def candidates(items: list[dict], ledger: dict, today, opts: dict) -> list[dict]:
    """Eligible originals, best first, each with its '_score' and what the score rests on."""
    uses, links = ledger["uses"], ledger.get("links", {})
    scores = relative_scores(items)
    by_id = {i["id"]: i for i in items}
    oldest_allowed = today - timedelta(days=opts["min_age_days"])
    gap = timedelta(days=opts["min_days_between"])
    eligible = []
    for item in items:
        if not image_urls(item) or (item.get("caption") or "").lstrip().lower().startswith(TAG):
            continue
        if _when(item["timestamp"]).date() > oldest_allowed:
            continue
        used = sorted(uses.get(item["id"], []) + ledger.get("remixed", {}).get(item["id"], []))
        if len(used) >= opts["max_per_photo"]:
            continue
        if used and today - datetime.fromisoformat(max(used)).date() < gap:
            continue
        score, based_on = scores.get(item["id"], 0.0), "original"
        settled = [by_id[r] for r in links.get(item["id"], [])
                   if r in by_id and (today - _when(by_id[r]["timestamp"]).date()).days >= SETTLE_DAYS]
        if settled:
            latest = max(settled, key=lambda r: r["timestamp"])
            score, based_on = scores.get(latest["id"], 0.0), "last repost"
            if score < opts["min_repost_score"]:
                continue  # today's audience did not respond to it
        if len(image_urls(item)) > 1:  # Threads favours carousels, so do reposts
            score = round(score * opts["carousel_bonus"], 2)
        eligible.append({**item, "_score": score, "_based_on": based_on})
    return sorted(eligible, key=lambda i: (-i["_score"], i["timestamp"]))


def with_insights(ig, ranked: list[dict], log=print) -> list[dict]:
    """Re-rank the finalists using saves and shares per person reached, if insights are allowed.

    Counts are small (most photos have 0-5 saves), so each photo's rate is blended toward
    the finalists' average as if it had PRIOR_REACH more people reached at that average,
    and the boost is capped at MAX_RATE_SCORE. Reach below the like count means Instagram
    no longer holds full data for that post, so it is ignored.
    """
    finalists, rest = ranked[:INSIGHT_FINALISTS], ranked[INSIGHT_FINALISTS:]
    counts: dict[str, tuple[int, int]] = {}
    for item in finalists:
        try:
            stats = ig.media_insights(item["id"])
        except InstagramError as exc:
            if exc.code == NO_PERMISSION:
                return ranked  # token without insights: likes and comments only
            continue  # e.g. too old for Instagram to keep insights
        except requests.RequestException:
            continue
        reach = stats.get("reach", 0)
        if reach and reach >= item.get("like_count", 0):
            counts[item["id"]] = (stats.get("saved", 0) + stats.get("shares", 0), reach)
    if len(counts) < 5:
        return ranked
    average = sum(e for e, _ in counts.values()) / sum(r for _, r in counts.values())
    if average <= 0:
        return ranked
    rescored = []
    for item in finalists:
        if item["id"] in counts:
            events, reach = counts[item["id"]]
            smoothed = (events + PRIOR_REACH * average) / (reach + PRIOR_REACH)
            rate_score = min(smoothed / average, MAX_RATE_SCORE)
            item = {**item, "_score": round(0.5 * item["_score"] + 0.5 * rate_score, 2),
                    "_based_on": item["_based_on"] + " + saves/shares"}
        rescored.append(item)
    log(f"Used reach, saves and shares for {len(counts)} of the top {len(finalists)} photos.")
    return sorted(rescored, key=lambda i: (-i["_score"], i["timestamp"])) + rest


def choose_from(ranked: list[dict], opts: dict, rng=random):
    pool = ranked[: max(1, opts["pool_size"])]
    if not pool:
        return None
    weights = [max(i["_score"], 0.05) for i in pool]
    return rng.choices(pool, weights=weights, k=1)[0]


def choose(items, ledger, today, opts, rng=random):
    return choose_from(candidates(items, ledger, today, opts), opts, rng)


# ---- running -------------------------------------------------------------------------

def maybe_repost(ig, host, queue_posts: list[dict], cfg: dict, now: datetime, *,
                 dry_run: bool = False, ignore_day: bool = False, download=None, log=print, rng=random,
                 threads=None, describe=None):
    """Repost one old photo if today is a posting day with nothing else to post.
    `now` must be in the account's local time zone. Returns a summary dict or None."""
    opts = settings(cfg)
    today = now.date()
    day = today.isoformat()
    if not opts["enabled"]:
        log("Reposts are switched off.")
        return None
    if now.weekday() not in slot_days(cfg) and not ignore_day:
        log("Not a posting day; no repost.")
        return None
    if any(p["status"] == "queued" for p in queue_posts):
        log("New photos are waiting in the queue; no repost.")
        return None
    sent_today = 0
    for p in queue_posts:
        stamp = p.get("posted_at") or p.get("attempted_at")
        if p["status"] in ("posted", "unknown") and stamp and _when(stamp).astimezone(now.tzinfo).date() == today:
            sent_today += 1
    ledger = load_ledger(host)
    if day in ledger["days"]:
        sent_today += 1
    if sent_today >= cfg["schedule"].get("max_per_day", 1) and not dry_run:
        log("Something was already posted today; no repost.")
        return None

    items = ig.list_media()
    ranked = with_insights(ig, candidates(items, ledger, today, opts), log)
    pick = choose_from(ranked, opts, rng)
    if not pick:
        log("No old photo is eligible for a repost right now.")
        return None
    urls = image_urls(pick)
    caption = repost_caption(pick.get("caption"))
    summary = {"original": pick["id"], "original_link": pick.get("permalink"),
               "original_date": pick["timestamp"][:10], "photos": len(urls),
               "times_before": len(ledger["uses"].get(pick["id"], [])), "caption": caption,
               "score": pick["_score"], "likes": pick.get("like_count", 0), "comments": pick.get("comments_count", 0)}
    if dry_run:
        log(f"[dry run] Would repost {pick.get('permalink')} from {summary['original_date']} "
            f"({len(urls)} photo(s), {summary['likes']} likes, {summary['comments']} comments, "
            f"score {pick['_score']} from {pick['_based_on']}, reposted {summary['times_before']}x before)")
        log(f"[dry run] Caption: {caption}")
        return summary

    download = download or (lambda url: _download(url))
    copies: list[str] = []
    try:
        try:
            for i, url in enumerate(urls):
                copies.append(host.put(f"{PREFIX}/img/{day}-{i:02d}.jpg", download(url), "image/jpeg",
                                       random_suffix=True))
            alts = describe(pick["id"], len(copies)) if describe else None
            container = make_container(ig, copies, caption, alts)
        except (requests.RequestException, InstagramError, HostingError) as exc:
            log(f"Repost skipped today, could not prepare it: {exc}")
            return None

        try:
            host.put(f"{PREFIX}/days/{day}", pick["id"].encode(), "text/plain")
        except HostingError as exc:
            log(f"Another run already reposted today ({exc}).")
            return None
        host.put(f"{PREFIX}/uses/{pick['id']}__{day}", b"1", "text/plain")
        try:
            media_id = ig.publish(container)
        except requests.RequestException as exc:
            log(f"UNKNOWN repost of {pick.get('permalink')}: no answer from Instagram ({exc}). Check the profile.")
            return {**summary, "status": "unknown"}
        except InstagramError as exc:
            if exc.transient or (exc.status or 0) >= 500:
                log(f"UNKNOWN repost of {pick.get('permalink')}: {exc}. Check the profile.")
                return {**summary, "status": "unknown"}
            host.put(f"{PREFIX}/result/{day}.failed.json",
                     json.dumps({"error": str(exc)}).encode(), "application/json")
            log(f"Repost refused by Instagram: {exc}")
            return {**summary, "status": "failed"}
        record = {"media_id": media_id, "posted_at": now.isoformat(), "original": pick["id"]}
        try:
            record["permalink"] = ig.permalink(media_id)
        except Exception:
            pass
        host.put(f"{PREFIX}/result/{day}.posted.json", json.dumps(record).encode(), "application/json")
        try:
            host.put(f"{PREFIX}/links/{pick['id']}__{media_id}", b"1", "text/plain")
        except Exception as exc:  # the repost is live either way; only its later scoring is lost
            log(f"Could not record which post is the repost: {exc}")
        log(f"REPOSTED {pick.get('permalink')} -> {record.get('permalink') or media_id}")
        result = {**summary, **record, "status": "posted"}
        if threads is not None:
            text, tag = threads_mod.text_for_repost(pick.get("caption"))
            result["threads"] = threads_mod.crosspost(threads, host, f"{PREFIX}/threads/{day}", copies, text, tag, log,
                                                      place=threads_mod.place_from_title(pick.get("caption")), alts=alts)
        return result
    finally:
        if copies:
            try:
                host.delete(copies)
            except Exception as exc:
                log(f"Could not delete temporary repost copies: {exc}")


def _download(url: str) -> bytes:
    response = requests.get(url, timeout=120)
    response.raise_for_status()
    return response.content
