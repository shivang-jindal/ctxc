"""Tooling script for the mini repo."""

from scripts.helper import normalize


class TokenTool:
    """Token helpers for the mini repo."""

    @staticmethod
    def clean(raw):
        """Clean a raw token."""
        return normalize(raw)


if __name__ == "__main__":
    print(TokenTool.clean("  demo  "))
