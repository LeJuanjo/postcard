"""Shared state in Postgres: one row per post, photo, skipped day and the settings.

Every change gets a new `rev`, so a computer asks for "everything after rev N". Changes are
serialised by one transaction lock, which keeps revs in commit order.

Who may change what:
- The computers own drafts and approved posts (the latest edit wins).
- The cloud owns a post from the moment it starts publishing it. A computer's copy can no
  longer overwrite it, so an old draft on a laptop can never bring a posted photo back.
"""
from __future__ import annotations

import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.rows import dict_row

KINDS = {"post", "photo", "settings", "skip"}
CLOUD_OWNED = {"publishing", "posted", "unclear"}
WRITE_LOCK = 720415
SCHEMA = """
create sequence if not exists organizer_rev;
create table if not exists organizer_docs (
  kind text not null, id text not null, rev bigint not null, body jsonb not null,
  primary key (kind, id));
create index if not exists organizer_docs_rev on organizer_docs (rev);
create table if not exists organizer_leases (name text primary key, until timestamptz not null);
create table if not exists organizer_values (name text primary key, value jsonb not null);
create table if not exists organizer_log (
  id bigserial primary key, at timestamptz not null default now(), message text not null);
"""


def utc_iso(now: datetime | None = None) -> str:
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Store:
    def __init__(self, url: str):
        # prepare_threshold=None: works through a connection pooler as well (Neon's default URL).
        self.conn = psycopg.connect(url, autocommit=True, row_factory=dict_row, prepare_threshold=None)
        if not self.conn.execute("select to_regclass('organizer_values') as t").fetchone()["t"]:
            with self.conn.transaction():
                self.conn.execute("select pg_advisory_xact_lock(%s)", (WRITE_LOCK,))
                self.conn.execute(SCHEMA)

    def close(self) -> None:
        self.conn.close()

    @contextmanager
    def _writing(self):
        with self.conn.transaction():
            self.conn.execute("select pg_advisory_xact_lock(%s)", (WRITE_LOCK,))
            yield

    def _put(self, kind: str, doc_id: str, body: dict) -> dict:
        row = self.conn.execute(
            "insert into organizer_docs (kind, id, rev, body) values (%s, %s, nextval('organizer_rev'), %s) "
            "on conflict (kind, id) do update set rev = excluded.rev, body = excluded.body returning kind, id, rev, body",
            (kind, doc_id, json.dumps(body))).fetchone()
        return row

    # ---- reading ---------------------------------------------------------------------

    def get(self, kind: str, doc_id: str) -> dict | None:
        return self.conn.execute("select kind, id, rev, body from organizer_docs where kind=%s and id=%s",
                                 (kind, doc_id)).fetchone()

    def bodies(self, kind: str) -> list[dict]:
        rows = self.conn.execute("select id, rev, body from organizer_docs where kind=%s order by id", (kind,)).fetchall()
        return [{**r["body"], "id": r["id"], "_rev": r["rev"]} for r in rows if not r["body"].get("deleted")]

    def since(self, rev: int) -> list[dict]:
        return self.conn.execute("select kind, id, rev, body from organizer_docs where rev > %s order by rev", (rev,)).fetchall()

    # ---- the computers' changes --------------------------------------------------------

    def sync(self, changes: list[dict], since: int) -> dict:
        """Apply a computer's changes, then return everything newer than `since`, and the
        prepared photos that no post needs any more (`unused`)."""
        unused: list[str] = []
        with self._writing():
            for change in changes:
                kind, doc_id, body = change["kind"], str(change["id"]), change["body"]
                if kind not in KINDS or not doc_id or not isinstance(body, dict):
                    raise ValueError("Bad change")
                current = self.conn.execute("select body from organizer_docs where kind=%s and id=%s",
                                            (kind, doc_id)).fetchone()
                accepted = merge(kind, current["body"] if current else None, body)
                if kind == "post" and current:
                    unused += set(current["body"].get("images") or []) - set(accepted.get("images") or [])
                # Refused edits still get a new rev, so the computer is sent the version that stands.
                self._put(kind, doc_id, accepted)
            rows = self.since(since)
        return {"docs": rows, "rev": max([since] + [r["rev"] for r in rows]),
                "unused": [url for url in unused if "/organizer/posts/" in url]}

    # ---- the cloud's changes -----------------------------------------------------------

    def put(self, kind: str, doc_id: str, body: dict) -> None:
        with self._writing():
            self._put(kind, doc_id, {**body, "updatedAt": utc_iso()})

    def patch(self, kind: str, doc_id: str, fields: dict, *, if_rev: int | None = None,
              if_status: str | None = None) -> dict | None:
        """Change some fields. With `if_rev`/`if_status` it only happens when nobody changed the
        document meanwhile; returns None if somebody did. This is the lock before publishing."""
        with self._writing():
            row = self.get(kind, doc_id)
            if not row or (if_rev is not None and row["rev"] != if_rev) \
                    or (if_status is not None and row["body"].get("status") != if_status):
                return None
            return self._put(kind, doc_id, {**row["body"], **fields, "updatedAt": utc_iso()})

    def record_use(self, photo_id: str, use: dict, extra: dict | None = None) -> None:
        with self._writing():
            row = self.get("photo", photo_id)
            if not row:
                return
            uses = merge_uses(row["body"].get("uses"), [use])
            self._put("photo", photo_id, {**row["body"], **(extra or {}), "uses": uses, "updatedAt": utc_iso()})

    # ---- one publisher at a time -------------------------------------------------------

    def lease(self, name: str, seconds: int, now: datetime | None = None) -> bool:
        now = now or datetime.now(timezone.utc)
        row = self.conn.execute(
            "insert into organizer_leases (name, until) values (%s, %s) on conflict (name) do update "
            "set until = excluded.until where organizer_leases.until < %s returning name",
            (name, now + timedelta(seconds=seconds), now)).fetchone()
        return row is not None

    def release(self, name: str) -> None:
        self.conn.execute("delete from organizer_leases where name=%s", (name,))

    # ---- the online half's own notes; never sent to the computers -------------------------

    def get_value(self, name: str):
        row = self.conn.execute("select value from organizer_values where name=%s", (name,)).fetchone()
        return row["value"] if row else None

    def set_value(self, name: str, value) -> None:
        self.conn.execute("insert into organizer_values (name, value) values (%s, %s) "
                          "on conflict (name) do update set value = excluded.value", (name, json.dumps(value)))

    def count(self, name: str) -> int:
        """Add one to a counter and return it."""
        return self.conn.execute(
            "insert into organizer_values (name, value) values (%s, '1') on conflict (name) do update "
            "set value = to_jsonb((organizer_values.value #>> '{}')::int + 1) returning (value #>> '{}')::int as n", (name,)).fetchone()["n"]

    # ---- log -----------------------------------------------------------------------------

    def log(self, message: str) -> None:
        """Keep a line for the app to show. The same line is not repeated on every run of a day."""
        self.conn.execute("insert into organizer_log (message) select %(m)s where not exists "
                          "(select 1 from organizer_log where message = %(m)s and at > now() - interval '20 hours')", {"m": message[:1000]})
        self.conn.execute("delete from organizer_log where id <= (select max(id) from organizer_log) - 300")

    def recent_log(self, limit: int = 40) -> list[dict]:
        rows = self.conn.execute("select at, message from organizer_log order by id desc limit %s", (limit,)).fetchall()
        return [{"at": utc_iso(r["at"]), "message": r["message"]} for r in rows]


def merge_uses(a: list | None, b: list | None) -> list:
    seen, out = set(), []
    for use in (a or []) + (b or []):
        key = (use.get("date"), use.get("kind"), use.get("post"))
        if key not in seen:
            seen.add(key)
            out.append(use)
    return sorted(out, key=lambda u: u.get("date") or "")


def merge(kind: str, current: dict | None, incoming: dict) -> dict:
    if current is None:
        return incoming
    if kind == "post" and current.get("status") in CLOUD_OWNED:
        return current
    newer = incoming if (incoming.get("updatedAt") or "") >= (current.get("updatedAt") or "") else current
    if kind == "photo":  # uses only ever grow; an online copy, once made, is never forgotten
        other = current if newer is incoming else incoming
        return {**newer, "uses": merge_uses(current.get("uses"), incoming.get("uses")),
                "url": newer.get("url") or other.get("url")}
    return newer
