"""Vercel entry point; see organizer/server.py."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from organizer.server import Handler  # noqa: E402


class handler(Handler):
    pass
