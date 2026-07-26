"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

# Always load project-root `.env`, regardless of process CWD.
_ROOT = Path(__file__).resolve().parents[1]
_ENV_FILE = _ROOT / ".env"
load_dotenv(_ENV_FILE, override=True)


class SettingsError(ValueError):
    """Invalid application configuration."""


@dataclass(frozen=True)
class Settings:
    portal_url: str
    username: str | None
    password: str | None
    config_warning: str | None = None

    @property
    def is_authenticated(self) -> bool:
        """True when both username and password are configured."""
        return bool(self.username and self.password)


def _validate_portal_url(raw: str) -> str:
    portal = (raw or "https://www.arcgis.com").strip().rstrip("/")
    parsed = urlparse(portal)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise SettingsError(
            "ARCGIS_PORTAL_URL must be an http(s) URL with a hostname "
            "(example: https://www.arcgis.com)."
        )
    return portal


def _build_settings_from_env() -> Settings:
    portal_url = _validate_portal_url(
        os.getenv("ARCGIS_PORTAL_URL", "https://www.arcgis.com")
    )
    username = os.getenv("ARCGIS_USERNAME") or None
    password = os.getenv("ARCGIS_PASSWORD") or None
    warning: str | None = None

    if bool(username) ^ bool(password):
        warning = (
            "Username or password is set without the other; "
            "using anonymous mode until both are provided."
        )
        username = None
        password = None

    return Settings(
        portal_url=portal_url,
        username=username,
        password=password,
        config_warning=warning,
    )


def get_settings() -> Settings:
    return _build_settings_from_env()


def reload_settings() -> Settings:
    """Re-read project `.env` (override existing env vars) and return fresh settings."""
    load_dotenv(_ENV_FILE, override=True)
    return _build_settings_from_env()
