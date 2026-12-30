"""Instagram publishing API, verified against the v27.0 docs.

Meta has two login types and the token decides which one applies:
- Unified login (new apps): token is used on graph.facebook.com, and the Instagram
  account is addressed by its numeric id (from /me/assigned_instagram_accounts).
- Instagram login (older apps): token starts with "IG", lives on graph.instagram.com,
  and the account is simply "me".
"""
from __future__ import annotations

import os
import time

import requests

FACEBOOK_HOST = os.environ.get("ORGANIZER_GRAPH_HOST", "https://graph.facebook.com")
INSTAGRAM_HOST = os.environ.get("ORGANIZER_INSTAGRAM_HOST", "https://graph.instagram.com")
VERSION = "v27.0"


class InstagramError(Exception):
    """Instagram answered with an explicit error (so we know the call did not succeed)."""

    def __init__(self, message: str, code=None, subcode=None, transient: bool = False, status: int | None = None):
        super().__init__(message)
        self.code, self.subcode, self.transient, self.status = code, subcode, transient, status


class Instagram:
    def __init__(self, token: str, account: str | None = None,
                 session: requests.Session | None = None, timeout: float = 60):
        self.token = token
        self.instagram_login = token.startswith("IG")
        self.base = INSTAGRAM_HOST if self.instagram_login else FACEBOOK_HOST
        self.account = "me" if self.instagram_login else account
        self.session = session or requests.Session()
        self.timeout = timeout

    def _call(self, method: str, path: str, *, params=None, data=None, versioned: bool = True) -> dict:
        url = f"{self.base}/{VERSION}/{path}" if versioned else f"{self.base}/{path}"
        response = self.session.request(
            method,
            url,
            params=params,
            data=data,
            headers={"Authorization": f"Bearer {self.token}"},
            timeout=self.timeout,
        )
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400 or "error" in body:
            err = body.get("error") or {}
            message = err.get("error_user_msg") or err.get("message") or f"HTTP {response.status_code}"
            raise InstagramError(
                message,
                code=err.get("code"),
                subcode=err.get("error_subcode"),
                transient=bool(err.get("is_transient")) or response.status_code >= 500,
                status=response.status_code,
            )
        return body

    def _acct(self, suffix: str = "") -> str:
        if not self.account:
            raise InstagramError("Instagram account not resolved yet; run 'status --online'")
        return f"{self.account}/{suffix}" if suffix else self.account

    def find_accounts(self) -> list[dict]:
        """Instagram professional accounts this token may act for: [{id, username}]."""
        if self.instagram_login:
            return [self._call("GET", "me", params={"fields": "id,username"})]
        return self._call("GET", "me/assigned_instagram_accounts", params={"fields": "id,username"}).get("data", [])

    def me(self) -> dict:
        return self._call("GET", self._acct(), params={"fields": "id,username,media_count"})

    def create_image_container(self, image_url: str, caption: str | None = None,
                               alt_text: str | None = None, carousel_item: bool = False) -> str:
        data = {"image_url": image_url}
        if carousel_item:
            data["is_carousel_item"] = "true"
        elif caption:
            data["caption"] = caption
        if alt_text:
            data["alt_text"] = alt_text[:1000]
        return self._call("POST", self._acct("media"), data=data)["id"]

    def create_carousel_container(self, children: list[str], caption: str | None = None) -> str:
        data = {"media_type": "CAROUSEL", "children": ",".join(children)}
        if caption:
            data["caption"] = caption
        return self._call("POST", self._acct("media"), data=data)["id"]

    def container_status(self, container_id: str) -> dict:
        return self._call("GET", container_id, params={"fields": "status_code,status"})

    def wait_until_ready(self, container_id: str, timeout: float = 300, interval: float = 5, sleep=time.sleep) -> None:
        waited = 0.0
        while True:
            info = self.container_status(container_id)
            code = info.get("status_code")
            if code == "FINISHED":
                return
            if code in ("ERROR", "EXPIRED"):
                raise InstagramError(f"Instagram could not process the photo ({code}: {info.get('status', '')})")
            if waited >= timeout:
                raise InstagramError("Instagram took too long to process the photo", transient=True)
            sleep(interval)
            waited += interval

    def publish(self, creation_id: str) -> str:
        return self._call("POST", self._acct("media_publish"), data={"creation_id": creation_id})["id"]

    def publishing_limit(self) -> dict:
        rows = self._call("GET", self._acct("content_publishing_limit"), params={"fields": "quota_usage,config"}).get("data", [])
        return rows[0] if rows else {}

    def list_media(self) -> list[dict]:
        """Every post on the account, newest first, with image URLs (follows paging)."""
        fields = ("id,caption,media_type,media_url,timestamp,permalink,like_count,comments_count,"
                  "children{media_type,media_url}")
        body = self._call("GET", self._acct("media"), params={"fields": fields, "limit": 100})
        items = list(body.get("data", []))
        next_url = body.get("paging", {}).get("next")
        while next_url:
            response = self.session.get(next_url, headers={"Authorization": f"Bearer {self.token}"},
                                        timeout=self.timeout)
            if response.status_code >= 400:
                raise InstagramError(f"Could not read older posts: HTTP {response.status_code}",
                                     transient=response.status_code >= 500, status=response.status_code)
            page = response.json()
            items.extend(page.get("data", []))
            next_url = page.get("paging", {}).get("next")
        return items

    def media_insights(self, media_id: str, metrics: str = "reach,saved,shares") -> dict[str, int]:
        """Lifetime insights of one post. Needs the instagram_manage_insights permission."""
        rows = self._call("GET", f"{media_id}/insights", params={"metric": metrics}).get("data", [])
        return {row["name"]: (row.get("values") or [{}])[0].get("value", 0) for row in rows}

    def permalink(self, media_id: str) -> str | None:
        return self._call("GET", media_id, params={"fields": "permalink"}).get("permalink")

    def media_alts(self, media_id: str) -> list[str | None]:
        """The descriptions of a post's photos, in slide order."""
        body = self._call("GET", media_id, params={"fields": "alt_text,children{alt_text}"})
        children = body.get("children", {}).get("data")
        return [item.get("alt_text") for item in (children or [body])]

    def refresh_token(self) -> dict:
        """Instagram-login tokens only: extend by 60 days. Returns {access_token, expires_in}."""
        return self._call(
            "GET", "refresh_access_token",
            params={"grant_type": "ig_refresh_token", "access_token": self.token},
            versioned=False,
        )
