"""Helper utilities for the mini repo."""

import re


def normalize(value):
    """Normalize a token value."""
    cleaned = re.sub(r"\s+", " ", value)
    return cleaned.strip()


def make_slug(value):
    """Make a slug from a value."""
    return normalize(value).replace(" ", "-")
