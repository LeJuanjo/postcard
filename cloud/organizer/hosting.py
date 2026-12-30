"""Vercel Blob client: holds queued photos (Instagram fetches them from a public URL)
and the cloud queue's small state files. Wire protocol mirrors the official @vercel/blob
SDK and was checked against a real store.
"""
from __future__ import annotations

import os
from pathlib import Path

import requests

API = os.environ.get("ORGANIZER_BLOB_API", "https://vercel.com/api/blob")
API_VERSION = "13"


class HostingError(Exception):
    pass


class BlobHost:
    def __init__(self, token: str, session: requests.Session | None = None, timeout: float = 120):
        self.token = token
        self.session = session or requests.Session()
        self.timeout = timeout
        parts = token.split("_")
        self.store_id = parts[3] if len(parts) > 3 else ""

    def _headers(self) -> dict:
        headers = {"authorization": f"Bearer {self.token}", "x-api-version": API_VERSION}
        if self.store_id:
            headers["x-vercel-blob-store-id"] = self.store_id
        return headers

    def _check(self, response) -> dict:
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400:
            err = body.get("error") if isinstance(body, dict) else None
            detail = err.get("message") if isinstance(err, dict) else err
            raise HostingError(f"Vercel Blob: {detail or 'HTTP ' + str(response.status_code)}")
        return body if isinstance(body, dict) else {}

    def put(self, name: str, data: bytes, content_type: str, random_suffix: bool = False,
            overwrite: bool = False) -> str:
        """Store bytes under `name` and return the public URL.

        Without a random suffix the call FAILS if the name already exists. The cloud
        queue relies on that to use a blob as an atomic "I am publishing this" lock.
        """
        headers = self._headers() | {
            "x-vercel-blob-access": "public",
            "x-content-type": content_type,
            "x-add-random-suffix": "1" if random_suffix else "0",
        }
        if overwrite:  # only for files that change in place; keep their CDN copy short-lived
            headers |= {"x-allow-overwrite": "1", "x-cache-control-max-age": "60"}
        response = self.session.put(f"{API}/", params={"pathname": name}, data=data,
                                    headers=headers, timeout=self.timeout)
        url = self._check(response).get("url")
        if not url:
            raise HostingError("Vercel Blob returned no URL")
        if ".public." not in url:
            raise HostingError("The Blob store is private; Instagram needs a PUBLIC store")
        return url

    def upload(self, path: Path, name: str) -> str:
        return self.put(name, path.read_bytes(), "image/jpeg", random_suffix=True)

    def list(self, prefix: str) -> list[dict]:
        """All blobs under a prefix: [{pathname, url, uploadedAt, ...}]."""
        blobs, cursor = [], None
        while True:
            params = {"prefix": prefix, "limit": "1000"}
            if cursor:
                params["cursor"] = cursor
            body = self._check(self.session.get(API, params=params, headers=self._headers(), timeout=self.timeout))
            blobs.extend(body.get("blobs", []))
            cursor = body.get("cursor")
            if not body.get("hasMore") or not cursor:
                return blobs

    def fetch(self, url: str) -> bytes:
        response = self.session.get(url, timeout=self.timeout)
        if response.status_code >= 400:
            raise HostingError(f"Could not read {url.rsplit('/', 1)[-1]}: HTTP {response.status_code}")
        return response.content

    def delete(self, urls: list[str]) -> None:
        if not urls:
            return
        response = self.session.post(f"{API}/delete", json={"urls": urls},
                                     headers=self._headers(), timeout=self.timeout)
        self._check(response)
