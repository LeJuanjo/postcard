"""Instagram containers: photos handed to Instagram but not yet public."""
from __future__ import annotations

TOKEN_ERROR = 190
# Access problems on Meta's side (expired token, permission removed, app restricted).
# The photo is fine, so the post just waits.
ACCESS_ERRORS = {TOKEN_ERROR, 10, 200}
RETRYABLE_SUBCODES = {2207042, 2207027, 2207008}  # daily limit, container not ready, container expired


def make_container(ig, urls: list[str], caption: str, alts: list | None = None) -> str:
    """Create the Instagram container for one photo or a carousel and wait until it is ready.
    Nothing is public after this; the post only goes live with ig.publish()."""
    alts = alts or [None] * len(urls)
    if len(urls) == 1:
        container = ig.create_image_container(urls[0], caption=caption, alt_text=alts[0])
    else:
        children = [ig.create_image_container(url, alt_text=alts[i], carousel_item=True)
                    for i, url in enumerate(urls)]
        for child in children:
            ig.wait_until_ready(child)
        container = ig.create_carousel_container(children, caption=caption)
    ig.wait_until_ready(container)
    return container
