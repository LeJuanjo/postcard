import threading
from datetime import datetime, timedelta, timezone

import pytest
import requests

from organizer import threads as threads_mod
from organizer.api import Instagram, InstagramError
from organizer.publisher import Publisher
from tests.fake_world import jpeg, old_feed

# Monday 4 January 2027, 09:10 in Paris
NOW = datetime(2027, 1, 4, 8, 10, tzinfo=timezone.utc)
APP = {"authorization": "Bearer app-key"}
CRON = {"authorization": "Bearer cron-secret"}


def settings(store, **extra):
    store.put("settings", "main", {"publishing": "live", **extra})


def upload(host, n=1, size=(800, 1000)):
    return [host.put(f"organizer/posts/x/{i:02d}.jpg", jpeg(size), "image/jpeg", random_suffix=True) for i in range(n)]


def photo(store, pid, **extra):
    store.put("photo", pid, {"subjects": ["lake"], "uses": [], **extra})


def old_photo(store, pid, **extra):
    photo(store, pid, firstPosted="2025-01-01", sourceMediaId=f"m-{pid}",
          uses=[{"date": "2025-01-01", "kind": "original", "post": "p"}], **extra)


def post(store, host, pid="p1", n=1, **extra):
    ids = [f"{pid}-ph{i}" for i in range(n)]
    for i in ids:
        photo(store, i)
    store.put("post", pid, {"status": "approved", "origin": "new", "caption": "Lake Bled, Slovenia", "hashtags": ["#lakebled", "#slovenia"],
                            "threadsText": "Would you swim here?", "alts": {i: f"alt {i}" for i in ids}, "photoIds": ids,
                            "images": upload(host, n), "scheduledAt": "2027-01-04T09:00", "createdAt": "2027-01-01T00:00:00.000Z", **extra})


def reserve(store, host, pid="r1", n=3):
    ids = [f"{pid}-ph{i}" for i in range(n)]
    for i in ids:
        old_photo(store, i)
    store.put("post", pid, {"status": "reserve", "origin": "remix", "caption": "[repost] Lakes", "hashtags": [], "photoIds": ids,
                            "images": upload(host, n), "createdAt": "2027-01-01T00:00:00.000Z"})
    return ids


def run(store, host, now=NOW, threads=True, live=True):
    client = threads_mod.Threads("t", "178") if threads else None
    if client:
        client.location_tags = False
        client.fixed_topic = "Photographers of Threads"
    ig = Instagram("EAAtest", account="178")
    return Publisher(store, host, now, ig=ig, threads=client).run()


def body(store, pid, kind="post"):
    return store.get(kind, pid)["body"]


# ---- the owner's posts ---------------------------------------------------------------

def test_due_carousel_goes_to_instagram_and_threads(store, host, world):
    settings(store)
    post(store, host, n=3)
    assert run(store, host)["action"] == "posted"
    [sent] = world.published
    assert sent["caption"] == "Lake Bled, Slovenia\n\n#lakebled #slovenia"
    assert sent["photos"] == 3 and sent["alts"] == ["alt p1-ph0", "alt p1-ph1", "alt p1-ph2"]
    assert world.threads[0]["caption"] == "Would you swim here?" and world.threads[0]["topic"] == "Photographers of Threads"
    assert world.threads[0]["alts"] == sent["alts"]
    done = body(store, "p1")
    assert done["status"] == "posted" and done["permalink"] and done["threads"]["status"] == "posted" and done["images"] == []
    used = body(store, "p1-ph1", "photo")
    assert used["firstPosted"] == "2027-01-04" and used["uses"][0]["kind"] == "original" and used["sourceMediaId"] == done["mediaId"]
    assert not [b for b in world.blobs if b.startswith("organizer/posts/")]  # photos tidied away


def test_nothing_goes_out_early_or_twice_a_day(store, host, world):
    settings(store)
    post(store, host, "later", scheduledAt="2027-01-04T18:00")
    assert run(store, host)["action"] == "none"
    post(store, host, "a")
    post(store, host, "b")
    assert run(store, host)["action"] == "posted"
    assert run(store, host)["reason"] == "Today's post is already out."
    assert len(world.published) == 1
    assert run(store, host, NOW + timedelta(days=1))["action"] == "posted"


def test_left_over_post_waits_for_its_time_of_day(store, host, world):
    settings(store)
    post(store, host, scheduledAt="2027-01-02T18:00")
    reserve(store, host)
    assert run(store, host, NOW - timedelta(hours=8))["action"] == "none"  # just after midnight
    assert run(store, host)["reason"] == "An approved post is still coming today."
    assert run(store, host, NOW + timedelta(hours=9))["post"] == "p1"


def test_log_does_not_repeat_itself(store):
    for _ in range(3):
        store.log("Posting is off")
    assert len(store.recent_log()) == 1


def test_schedule_follows_the_account_time_zone(store, host, world):
    settings(store, timezone="America/Guayaquil")
    post(store, host)
    assert run(store, host)["action"] == "none"  # 03:10 in Guayaquil
    assert run(store, host, NOW + timedelta(hours=6))["action"] == "posted"


def test_test_mode_sends_nothing(store, host, world):
    settings(store, publishing="test")
    post(store, host)
    assert Publisher(store, None, NOW).run()["action"] == "test"
    assert world.published == [] and body(store, "p1")["status"] == "approved"


def test_refused_post_fails_with_reason_and_the_slot_is_filled(store, host, world):
    settings(store)
    post(store, host)
    reserve(store, host)
    world.fail_publish = "refuse"
    assert run(store, host)["action"] == "failed"
    assert body(store, "p1")["error"] == "The caption was too long."
    world.fail_publish = None
    assert run(store, host)["post"] == "r1"


def test_expired_token_keeps_the_post(store, host, world):
    settings(store)
    post(store, host)
    world.fail_publish = "expired"
    for _ in range(7):
        assert run(store, host)["action"] == "retry"
    world.fail_publish = None
    assert run(store, host)["action"] == "posted" and len(world.published) == 1


def test_lost_answer_is_never_sent_again(store, host, world):
    settings(store)
    post(store, host)
    reserve(store, host)
    world.fail_publish = "drop"
    assert run(store, host)["action"] == "unclear"
    world.fail_publish = None
    assert run(store, host)["action"] == "none"  # counts as today's post
    assert len(world.published) == 1


def test_crash_while_publishing_becomes_unclear(store, host, world):
    settings(store, fallback={"enabled": False})
    post(store, host, status="publishing", attemptedAt="2027-01-04T07:00:00.000Z")
    run(store, host)
    assert body(store, "p1")["status"] == "unclear" and world.published == []


def test_edit_during_preparation_is_not_lost(store, host, world):
    settings(store)
    post(store, host)
    stale = next(p for p in store.bodies("post") if p["id"] == "p1")
    store.patch("post", "p1", {"caption": "Better words"})
    assert Publisher(store, host, NOW, ig=Instagram("EAAtest", account="178")).publish(stale)["action"] == "retry"
    assert world.published == []
    run(store, host)
    assert world.published[0]["caption"].startswith("Better words")


def test_threads_failure_leaves_instagram_alone(store, host, world):
    settings(store)
    post(store, host)
    pub = Publisher(store, host, NOW, ig=Instagram("EAAtest", account="178"), threads=threads_mod.Threads("t", "178"))
    pub.threads.publish = lambda c: (_ for _ in ()).throw(threads_mod.ThreadsError("nope", status=400))
    assert pub.run()["action"] == "posted"
    assert body(store, "p1")["status"] == "posted" and body(store, "p1")["threads"]["status"] == "failed"


def test_missing_uploads_do_not_block_the_day(store, host, world):
    settings(store)
    post(store, host, images=[])
    assert run(store, host)["action"] == "none" and world.published == []


def test_post_without_text_waits_for_the_captions(store, host, world):
    settings(store)
    post(store, host, caption="")
    reserve(store, host)
    assert run(store, host)["action"] == "none" and world.published == []
    store.patch("post", "p1", {"caption": "Now it has words"})
    assert run(store, host)["action"] == "posted"


# ---- when the app is not used ----------------------------------------------------------

def test_fallback_takes_turns(store, host, world):
    settings(store)
    world.feed = old_feed(world.base)
    ids = reserve(store, host, "r1")
    reserve(store, host, "r2")
    first = run(store, host)
    assert first == {**first, "action": "posted", "post": "r1"}
    assert body(store, ids[0], "photo")["uses"][-1]["kind"] == "remix"
    assert run(store, host, NOW + timedelta(days=1))["action"] == "none"      # Tuesday is not a posting day
    second = run(store, host, NOW + timedelta(days=2))
    assert second["action"] == "posted" and second["post"] == "repost-2027-01-06"
    assert body(store, "repost-2027-01-06")["caption"].startswith("[repost] Old photo")
    assert run(store, host, NOW + timedelta(days=4))["post"] == "r2"
    assert [p["caption"][:8] for p in world.published] == ["[repost]"] * 3 and len(world.threads) == 3


def test_fallback_waits_for_the_slot_and_respects_the_owner(store, host, world):
    settings(store)
    reserve(store, host)
    assert run(store, host, NOW - timedelta(hours=1))["reason"] == "Today's slot has not come yet."
    post(store, host, "evening", scheduledAt="2027-01-04T20:00")
    assert run(store, host)["reason"] == "An approved post is still coming today."
    store.patch("post", "evening", {"scheduledAt": "2027-01-08T09:00"})  # a post on a later day does not block today
    store.put("skip", "2027-01-04", {})
    assert run(store, host)["reason"] == "You chose to skip today."
    store.put("skip", "2027-01-04", {"deleted": True})
    assert run(store, host)["post"] == "r1"


def test_drafts_never_go_out_and_do_not_block(store, host, world):
    settings(store)
    post(store, host, "draft", status="draft")
    reserve(store, host)
    assert run(store, host)["post"] == "r1" and body(store, "draft")["status"] == "draft"


def test_remix_with_a_recently_used_photo_is_passed_over(store, host, world):
    settings(store)
    ids = reserve(store, host)
    store.record_use(ids[0], {"date": "2026-12-20", "kind": "repost", "post": "x"})
    world.feed = old_feed(world.base)
    assert run(store, host)["post"] == "repost-2027-01-04"


def test_repost_happens_once_and_with_nothing_left_nothing_breaks(store, host, world):
    settings(store)
    assert run(store, host)["reason"] == "No remix or repost is available."
    world.feed = old_feed(world.base, 1)
    assert run(store, host, NOW + timedelta(hours=1))["action"] == "none"  # looks again after two hours
    assert run(store, host, NOW + timedelta(hours=3))["action"] == "posted"
    assert run(store, host, NOW + timedelta(hours=4))["action"] == "none" and len(world.published) == 1
    assert run(store, host, NOW + timedelta(days=2))["reason"] == "No remix or repost is available."


def test_fallback_can_be_switched_off(store, host, world):
    settings(store, fallback={"enabled": False})
    reserve(store, host)
    assert run(store, host)["action"] == "none"


# ---- sharing between computers -----------------------------------------------------------

def change(pid, at, **extra):
    return {"kind": "post", "id": pid, "body": {"status": "draft", "updatedAt": at, **extra}}


def test_two_computers_see_each_others_edits(store):
    a = store.sync([change("p", "2027-01-01T10:00:00.000Z", caption="from the PC")], 0)
    b = store.sync([], 0)
    assert b["docs"][0]["body"]["caption"] == "from the PC" and b["rev"] == a["rev"]
    store.sync([change("p", "2027-01-01T11:00:00.000Z", caption="from the Mac")], b["rev"])
    assert store.sync([], a["rev"])["docs"][0]["body"]["caption"] == "from the Mac"
    late = store.sync([change("p", "2027-01-01T09:00:00.000Z", caption="old, sent late")], 0)
    assert late["docs"][0]["body"]["caption"] == "from the Mac"


def test_an_old_copy_cannot_bring_a_posted_photo_back(store, host, world):
    settings(store)
    post(store, host)
    run(store, host)
    answer = store.sync([change("p1", "2099-01-01T00:00:00.000Z", status_="x")], 0)
    assert next(d for d in answer["docs"] if d["id"] == "p1")["body"]["status"] == "posted"


def test_photo_uses_from_both_sides_are_kept(store):
    use = lambda d: {"date": d, "kind": "original", "post": d}
    doc = lambda at, **e: {"kind": "photo", "id": "x", "body": {"updatedAt": at, **e}}
    store.sync([doc("2027-01-02T00:00:00.000Z", uses=[use("2027-01-02")], url="u")], 0)
    out = store.sync([doc("2027-01-03T00:00:00.000Z", uses=[use("2027-01-01")])], 0)["docs"][0]["body"]
    assert len(out["uses"]) == 2 and out["url"] == "u"


def test_only_one_publisher_runs(store):
    assert store.lease("publish", 60) and not store.lease("publish", 60)
    store.release("publish")
    assert store.lease("publish", 60)


# ---- over HTTP ---------------------------------------------------------------------------

def test_every_route_needs_its_key(app, store):
    for method, path in [("get", "run"), ("get", "status"), ("post", "sync"), ("post", "upload"), ("post", "publish"),
                         ("post", "resolve"), ("post", "feed"), ("post", "threads/link"), ("post", "threads/token"), ("post", "instagram/token")]:
        for headers in ({}, {"authorization": "Bearer wrong"}, CRON if path != "run" else APP):
            assert getattr(requests, method)(f"{app}/api/{path}", headers=headers).status_code == 401, path
    assert requests.get(f"{app}/api/nothing", headers=APP).status_code == 404


def test_full_round_over_http(app, store, world):
    assert requests.get(f"{app}/api/status", headers=APP).json()["instagram"] == {"connected": True, "username": "demo.photography"}
    url = requests.post(f"{app}/api/upload?name=posts/p9/00", data=jpeg(), headers=APP).json()["url"]
    changes = [{"kind": "settings", "id": "main", "body": {"publishing": "live", "updatedAt": "2027-01-01T00:00:00.000Z"}},
               {"kind": "post", "id": "p9", "body": {"status": "approved", "caption": "Hi", "photoIds": ["z"], "images": [url],
                                                     "scheduledAt": "2030-01-01T09:00", "updatedAt": "2027-01-01T00:00:00.000Z"}}]
    rev = requests.post(f"{app}/api/sync", json={"since": 0, "changes": changes}, headers=APP).json()["rev"]
    answer = requests.post(f"{app}/api/publish", json={"id": "p9"}, headers=APP).json()
    assert answer["action"] == "posted" and world.published[0]["caption"] == "Hi"
    assert requests.post(f"{app}/api/publish", json={"id": "p9"}, headers=APP).status_code == 409
    news = requests.post(f"{app}/api/sync", json={"since": rev, "changes": []}, headers=APP).json()["docs"]
    assert news[-1]["body"]["status"] == "posted"
    assert requests.get(f"{app}/api/run", headers=CRON).status_code == 200


def test_two_presses_of_post_now_send_one_post(app, store, host, world):
    settings(store)
    post(store, host)
    codes = []
    press = lambda: codes.append(requests.post(f"{app}/api/publish", json={"id": "p1"}, headers=APP).status_code)
    workers = [threading.Thread(target=press) for _ in range(5)]
    [w.start() for w in workers], [w.join() for w in workers]
    assert codes.count(200) == 1 and len(world.published) == 1


def test_replaced_photos_are_deleted_online(app, store, host, world):
    post(store, host, n=2)
    old = body(store, "p1")["images"]
    keep = {**body(store, "p1"), "images": old[:1], "updatedAt": "2099-01-01T00:00:00.000Z"}
    requests.post(f"{app}/api/sync", json={"since": 0, "changes": [{"kind": "post", "id": "p1", "body": keep}]}, headers=APP)
    assert requests.get(old[0]).status_code == 200 and requests.get(old[1]).status_code == 404


@pytest.mark.parametrize("name,data", [("../secrets/x", jpeg()), ("posts/a/00", b"<html>"), ("", jpeg())], ids=["path", "html", "empty"])
def test_upload_refuses_anything_but_photos(app, store, name, data):
    assert requests.post(f"{app}/api/upload", params={"name": name}, data=data, headers=APP).status_code == 400


def test_resolving_an_unclear_post(app, store, host, world):
    settings(store)
    post(store, host, status="unclear", attemptedAt="2027-01-04T08:00:00.000Z")
    requests.post(f"{app}/api/resolve", json={"id": "p1", "outcome": "posted"}, headers=APP)
    assert body(store, "p1")["status"] == "posted" and body(store, "p1-ph0", "photo")["firstPosted"] == "2027-01-04"
    post(store, host, "p2", status="unclear", attemptedAt="2027-01-04T08:00:00.000Z")
    requests.post(f"{app}/api/resolve", json={"id": "p2", "outcome": "retry"}, headers=APP)
    assert body(store, "p2")["status"] == "approved"


def test_idle_runs_contact_nobody(store, host, world):
    settings(store)
    calls = []
    pub = lambda now: Publisher(store, None, now, connect=lambda: calls.append(1))
    post(store, host, scheduledAt="2027-01-04T20:00")
    pub(NOW).run(), pub(NOW + timedelta(days=1, hours=-4)).run()
    assert calls == []


def test_backup_copies_stop_before_the_free_limit(app, store, world):
    store.set_value(f"uploads-{datetime.now(timezone.utc):%Y-%m}", 1200)
    assert requests.post(f"{app}/api/upload?name=photos/a", data=jpeg(), headers=APP).status_code == 429
    assert requests.post(f"{app}/api/upload?name=posts/a/00", data=jpeg(), headers=APP).status_code == 200


def test_threads_login_is_stored_and_not_shared_with_the_computers(app, store, world):
    threads_mod.save_token(store, "cron-secret", {"token": "SECRET", "user_id": "178", "username": "me", "refreshed_at": "2099-01-01T00:00:00+00:00"})
    assert requests.get(f"{app}/api/status", headers=APP).json()["threads"] == {"connected": True, "username": "demo.photography"}
    assert "SECRET" not in str(store.get_value("threads")) and store.sync([], 0)["docs"] == []


def test_threads_login_only_from_the_app(app, store, world):
    link = requests.post(f"{app}/api/threads/link", headers=APP).json()["url"]
    assert "state=" in link and link.startswith("https://threads.net/oauth/authorize")
    assert "expired" in requests.get(f"{app}/api/threads/callback?code=x&state=1.bad").text


# ---- photo descriptions ------------------------------------------------------------------

def carousel(base, alts):
    [item] = old_feed(base, 1)
    kids = [{"media_type": "IMAGE", "media_url": f"{base}/feedphoto/{i}"} for i in range(len(alts))]
    return {**item, "media_type": "CAROUSEL_ALBUM", "children": {"data": kids}, "_alts": alts}


def test_repost_takes_the_descriptions_along(store, host, world):
    settings(store)
    world.feed = [carousel(world.base, ["there 1", "there 2", None])]
    old_photo(store, "x", alt="mine 1")
    store.patch("photo", "x", {"sourceMediaId": "old0", "sourceIndex": 0})
    assert run(store, host)["action"] == "posted"
    assert world.published[0]["alts"] == ["mine 1", "there 2", None] == world.threads[0]["alts"]


def test_repost_goes_out_when_old_descriptions_cannot_be_read(store, host, world):
    settings(store)
    world.feed = old_feed(world.base, 1)
    ig = Instagram("EAAtest", account="178")
    ig.media_alts = lambda i: (_ for _ in ()).throw(InstagramError("no", code=100))
    assert Publisher(store, host, NOW, ig=ig).run()["action"] == "posted"
    assert world.published[0]["alts"] == [None]


def test_threads_post_survives_refused_descriptions(store, host, world):
    settings(store)
    post(store, host, n=2)
    world.threads_refuses_alts = True
    run(store, host)
    assert body(store, "p1")["threads"]["status"] == "posted" and world.threads[0]["alts"] == [None, None]


# ---- what the app is told ------------------------------------------------------------------

def test_status_notices_lost_logins_and_the_last_run(app, store, world):
    ask = lambda **q: requests.get(f"{app}/api/status", headers=APP, params=q).json()
    threads_mod.save_token(store, "cron-secret", {"token": "t", "user_id": "178", "username": "me", "refreshed_at": "2099-01-01T00:00:00+00:00"})
    assert ask()["lastRun"] is None
    requests.get(f"{app}/api/run", headers=CRON)
    world.logged_out = ["instagram", "threads"]
    now = ask()
    assert now["lastRun"]
    for name in ("instagram", "threads"):
        assert now[name] == {"connected": False, "error": "Error validating access token", "temporary": False}


def test_expiring_instagram_tokens_are_renewed_and_kept_sealed(store, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from organizer import server
    monkeypatch.setenv("IG_ACCESS_TOKEN", "IGfirst")
    assert server.instagram_login(store)["token"] == "IGfirst"
    kept = threads_mod.unseal("cron-secret", store.get_value("instagram").encode())
    kept["at"] = (datetime.now(timezone.utc) - timedelta(days=31)).isoformat()
    store.set_value("instagram", threads_mod.seal("cron-secret", kept).decode())
    assert server.instagram_login(store)["token"] == "IGnew" == server.instagram_login(store)["token"]
    assert "IGnew" not in store.get_value("instagram")
    monkeypatch.setenv("IG_ACCESS_TOKEN", "IGother")  # the owner put in a new one
    assert server.instagram_login(store)["token"] == "IGother"
    monkeypatch.setenv("IG_ACCESS_TOKEN", "EAAtest")
    assert server.instagram_login(store)["token"] == "EAAtest"


# ---- connecting with a pasted token --------------------------------------------------------

def paste(app, name, token):
    r = requests.post(f"{app}/api/{name}/token", headers=APP, json={"token": token})
    return r.status_code, r.json().get("username") or r.json()["error"]


def test_a_pasted_token_connects_without_vercel(app, store, world, monkeypatch):
    for name in ("IG_ACCESS_TOKEN", "THREADS_APP_ID", "THREADS_APP_SECRET"):
        monkeypatch.delenv(name)
    ask = lambda: requests.get(f"{app}/api/status", headers=APP).json()
    now = ask()
    assert now["instagram"] == now["threads"] == {"connected": False, "missing": True} and now["threadsLogin"] is False
    assert paste(app, "instagram", " EAAmine\nrest ") == (200, "demo.photography")
    assert paste(app, "threads", "THmine") == (200, "demo.photography")
    now = ask()
    assert now["instagram"] == now["threads"] == {"connected": True, "username": "demo.photography"}
    assert threads_mod.unseal("cron-secret", store.get_value("instagram").encode())["token"] == "EAAminerest"
    assert threads_mod.load_token(store, "cron-secret")["user_id"] == "178"
    kept = str(store.get_value("instagram")) + str(store.get_value("threads")) + str(now)
    assert "mine" not in kept and store.sync([], 0)["docs"] == []
    monkeypatch.setenv("IG_ACCESS_TOKEN", "EAAold")
    from organizer import server
    assert server.instagram_login(store)["token"] == "EAAminerest"


@pytest.mark.parametrize("name,token,hint", [
    ("instagram", "123456789012345", "an ID"), ("instagram", "0123456789abcdef" * 2, "app secret"), ("instagram", "THAAx1", "for Threads"),
    ("threads", "IGAAx1", "for Instagram"), ("threads", "hello <b>", "look like a token"), ("instagram", "", "look like a token")])
def test_the_wrong_text_gets_a_hint(app, store, name, token, hint):
    code, said = paste(app, name, token)
    assert code == 400 and hint in said and store.get_value(name) is None


def test_a_token_that_cannot_post_is_not_kept(app, store, world):
    world.logged_out = ["instagram", "threads"]
    assert all("accept this token" in paste(app, *t)[1] for t in (("instagram", "EAAx1"), ("instagram", "IGAAx1"), ("threads", "THx11")))
    world.logged_out, world.read_only = [], True
    assert "instagram_content_publish" in paste(app, "instagram", "EAAx1")[1] and "threads_content_publish" in paste(app, "threads", "THx11")[1]
    world.read_only, world.accounts = False, []
    assert "no Instagram account" in paste(app, "instagram", "EAAx1")[1]
    world.accounts = [{"id": "1"}, {"id": "2"}]
    assert "2 Instagram accounts" in paste(app, "instagram", "EAAx1")[1]
    assert store.get_value("instagram") is store.get_value("threads") is None


def test_missing_parts_are_explained_in_plain_words(app, store, monkeypatch):
    from organizer import server
    monkeypatch.delenv("BLOB_READ_WRITE_TOKEN")
    photos = requests.get(f"{app}/api/status", headers=APP).json()["photos"]
    assert "no photo storage yet" in photos["error"]
    assert not any(name in text for name in server.MISSING for text in server.MISSING.values())
