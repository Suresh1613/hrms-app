"""Fernet (AES-128-CBC + HMAC-SHA256) authenticated encryption for PII columns + masking."""
from cryptography.fernet import Fernet

from .config import settings

_fernet = Fernet(settings.pii_encryption_key.encode())


def encrypt(value: str | None) -> str | None:
    return _fernet.encrypt(value.encode()).decode() if value else None


def decrypt(token: str | None) -> str | None:
    return _fernet.decrypt(token.encode()).decode() if token else None


def mask(last4: str | None, width: int = 10) -> str | None:
    return ("X" * (width - 4) + last4) if last4 else None
