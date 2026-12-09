import hashlib
import logging
import re
import secrets
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from backend.config import (
    get_jwt_access_ttl_seconds,
    get_jwt_audience,
    get_jwt_issuer,
    get_jwt_refresh_ttl_seconds,
    get_jwt_secret_key,
)
from backend.db.database import db_manager, utc_now

logger = logging.getLogger("self_learning_agent.auth")

_EMAIL_RE = re.compile(
    r"^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$"
)
_PASSWORD_HASHER = PasswordHasher()
_DUMMY_ARGON2_HASH = _PASSWORD_HASHER.hash("DummyConstantTimeComparison#2026")


class DuplicateEmailError(ValueError):
    """Raised when attempting to register an already existing email address."""


class AuthTokenError(ValueError):
    """Raised when an access or refresh token is invalid, expired, or revoked."""


def validate_email(email: str) -> str:
    """Normalize and validate an email address."""
    cleaned = (email or "").strip().lower()
    if not cleaned or len(cleaned) > 254 or not _EMAIL_RE.match(cleaned):
        raise ValueError("Please provide a valid email address.")
    return cleaned


def validate_password_strength(password: str) -> str:
    """Enforce baseline password length and character diversity without storing plaintext."""
    if not isinstance(password, str) or len(password) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    if len(password) > 128:
        raise ValueError("Password must not exceed 128 characters.")
    if not any(ch.isalpha() for ch in password) or not any(ch.isdigit() for ch in password):
        raise ValueError("Password must include at least one letter and one number.")
    return password


def hash_password(password: str) -> str:
    """Hash a password with Argon2id."""
    return _PASSWORD_HASHER.hash(password)


def verify_password(password_hash: Optional[str], password: str) -> bool:
    """Verify a plaintext password against an Argon2 hash in constant time."""
    if not password_hash or not isinstance(password, str):
        try:
            _PASSWORD_HASHER.verify(_DUMMY_ARGON2_HASH, str(password or ""))
        except Exception:
            pass
        return False
    try:
        return bool(_PASSWORD_HASHER.verify(password_hash, password))
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def hash_refresh_token(raw_token: str) -> str:
    """Compute SHA-256 hex digest for storing opaque refresh tokens safely."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


class AuthService:
    """Multi-user Argon2 + JWT authentication and refresh-token rotation service."""

    def register_user(self, email: str, password: str) -> Dict[str, Any]:
        clean_email = validate_email(email)
        validate_password_strength(password)
        pw_hash = hash_password(password)
        user_id = f"usr_{uuid.uuid4().hex}"
        now = utc_now()

        try:
            with db_manager.transaction() as conn:
                existing = conn.execute(
                    "SELECT 1 FROM users WHERE email = ?",
                    (clean_email,),
                ).fetchone()
                if existing:
                    raise DuplicateEmailError("An account with this email already exists.")
                conn.execute(
                    """
                    INSERT INTO users (
                        user_id, email, password_hash, is_legacy, is_active, role, created_at, updated_at
                    ) VALUES (?, ?, ?, 0, 1, 'user', ?, ?)
                    """,
                    (user_id, clean_email, pw_hash, now, now),
                )
        except sqlite3.IntegrityError as exc:
            raise DuplicateEmailError("An account with this email already exists.") from exc

        logger.info(f"Registered new user {user_id}")
        return {
            "user_id": user_id,
            "email": clean_email,
            "role": "user",
            "created_at": now,
        }

    def authenticate_user(self, email: str, password: str) -> Optional[Dict[str, Any]]:
        try:
            clean_email = validate_email(email)
        except ValueError:
            verify_password(None, password)
            return None

        with db_manager.read_connection() as conn:
            row = conn.execute(
                """
                SELECT user_id, email, password_hash, is_legacy, is_active, role, created_at
                FROM users
                WHERE email = ?
                """,
                (clean_email,),
            ).fetchone()

        if not row or not row["is_active"] or row["is_legacy"] or not row["password_hash"]:
            verify_password(None, password)
            return None

        if not verify_password(row["password_hash"], password):
            return None

        if _PASSWORD_HASHER.check_needs_rehash(row["password_hash"]):
            new_hash = hash_password(password)
            with db_manager.transaction() as conn:
                conn.execute(
                    "UPDATE users SET password_hash = ?, updated_at = ? WHERE user_id = ?",
                    (new_hash, utc_now(), row["user_id"]),
                )

        return {
            "user_id": row["user_id"],
            "email": row["email"],
            "role": row["role"] or "user",
            "created_at": row["created_at"],
        }

    def get_user_profile(self, user_id: str) -> Optional[Dict[str, Any]]:
        if not user_id or not user_id.strip():
            return None
        with db_manager.read_connection() as conn:
            row = conn.execute(
                """
                SELECT user_id, email, role, is_active, is_legacy, created_at
                FROM users
                WHERE user_id = ?
                """,
                (user_id.strip(),),
            ).fetchone()
        if not row or not row["is_active"] or row["is_legacy"]:
            return None
        return {
            "user_id": row["user_id"],
            "email": row["email"],
            "role": row["role"] or "user",
            "created_at": row["created_at"],
        }

    def create_access_token(self, user: Dict[str, Any]) -> Tuple[str, int, str]:
        now_dt = datetime.now(timezone.utc)
        ttl = get_jwt_access_ttl_seconds()
        exp_dt = now_dt + timedelta(seconds=ttl)
        jti = str(uuid.uuid4())
        payload = {
            "sub": user["user_id"],
            "email": user["email"],
            "role": user.get("role", "user"),
            "iss": get_jwt_issuer(),
            "aud": get_jwt_audience(),
            "iat": int(now_dt.timestamp()),
            "nbf": int(now_dt.timestamp()),
            "exp": int(exp_dt.timestamp()),
            "jti": jti,
            "type": "access",
        }
        token = jwt.encode(payload, get_jwt_secret_key(), algorithm="HS256")
        return token, ttl, jti

    def decode_access_token(self, token: str) -> Dict[str, Any]:
        if not token or not isinstance(token, str):
            raise AuthTokenError("Missing access token.")
        try:
            payload = jwt.decode(
                token,
                get_jwt_secret_key(),
                algorithms=["HS256"],
                issuer=get_jwt_issuer(),
                audience=get_jwt_audience(),
                options={"require": ["sub", "exp", "iat", "iss", "aud", "jti", "type"]},
            )
        except jwt.ExpiredSignatureError as exc:
            raise AuthTokenError("Access token has expired.") from exc
        except jwt.InvalidTokenError as exc:
            raise AuthTokenError("Invalid access token.") from exc

        if payload.get("type") != "access":
            raise AuthTokenError("Invalid token type.")

        user_id = str(payload.get("sub") or "").strip()
        jti = str(payload.get("jti") or "").strip()
        if not user_id or not jti:
            raise AuthTokenError("Invalid token claims.")

        with db_manager.read_connection() as conn:
            revoked = conn.execute(
                "SELECT 1 FROM revoked_tokens WHERE jti = ?",
                (jti,),
            ).fetchone()
            if revoked:
                raise AuthTokenError("Access token has been revoked.")

            user_row = conn.execute(
                "SELECT user_id, email, role, is_active, is_legacy FROM users WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            if (
                not user_row
                or not user_row["is_active"]
                or user_row["is_legacy"]
            ):
                raise AuthTokenError("Authenticated user account is inactive or invalid.")

        return {
            "user_id": user_row["user_id"],
            "email": user_row["email"],
            "role": user_row["role"] or "user",
            "jti": jti,
            "exp": int(payload["exp"]),
        }

    def issue_session_tokens(
        self,
        user: Dict[str, Any],
        family_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        access_token, expires_in, _ = self.create_access_token(user)
        raw_refresh = secrets.token_urlsafe(48)
        token_hash = hash_refresh_token(raw_refresh)
        token_id = str(uuid.uuid4())
        fam_id = family_id or str(uuid.uuid4())
        now_dt = datetime.now(timezone.utc)
        refresh_ttl = get_jwt_refresh_ttl_seconds()
        exp_iso = (now_dt + timedelta(seconds=refresh_ttl)).isoformat()

        with db_manager.transaction() as conn:
            conn.execute(
                """
                INSERT INTO refresh_tokens (
                    token_id, user_id, token_hash, family_id, expires_at, revoked_at, replaced_by, created_at
                ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)
                """,
                (token_id, user["user_id"], token_hash, fam_id, exp_iso, now_dt.isoformat()),
            )

        return {
            "access_token": access_token,
            "token_type": "bearer",
            "expires_in": expires_in,
            "refresh_token": raw_refresh,
            "refresh_expires_in": refresh_ttl,
            "user": {
                "user_id": user["user_id"],
                "email": user["email"],
                "role": user.get("role", "user"),
            },
        }

    def rotate_refresh_token(self, raw_refresh_token: str) -> Dict[str, Any]:
        if not raw_refresh_token or not isinstance(raw_refresh_token, str):
            raise AuthTokenError("Missing refresh token.")

        token_hash = hash_refresh_token(raw_refresh_token.strip())
        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.isoformat()

        error_msg: Optional[str] = None
        new_raw = ""
        refresh_ttl = get_jwt_refresh_ttl_seconds()
        user: Dict[str, Any] = {}

        with db_manager.transaction() as conn:
            row = conn.execute(
                """
                SELECT rt.token_id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at,
                       u.email, u.role, u.is_active, u.is_legacy
                FROM refresh_tokens rt
                JOIN users u ON u.user_id = rt.user_id
                WHERE rt.token_hash = ?
                """,
                (token_hash,),
            ).fetchone()

            if not row:
                error_msg = "Invalid refresh token."
            elif row["revoked_at"] is not None:
                # Reuse of a rotated/revoked refresh token: commit family revocation before raising
                conn.execute(
                    "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?",
                    (now_iso, row["family_id"]),
                )
                error_msg = "Refresh token has been revoked."
            else:
                exp_dt = datetime.fromisoformat(row["expires_at"])
                if exp_dt.tzinfo is None:
                    exp_dt = exp_dt.replace(tzinfo=timezone.utc)
                if exp_dt <= now_dt:
                    conn.execute(
                        "UPDATE refresh_tokens SET revoked_at = ? WHERE token_id = ?",
                        (now_iso, row["token_id"]),
                    )
                    error_msg = "Refresh token has expired."
                elif not row["is_active"] or row["is_legacy"]:
                    error_msg = "User account is inactive."
                else:
                    new_raw = secrets.token_urlsafe(48)
                    new_hash = hash_refresh_token(new_raw)
                    new_id = str(uuid.uuid4())
                    new_exp_iso = (now_dt + timedelta(seconds=refresh_ttl)).isoformat()

                    conn.execute(
                        "UPDATE refresh_tokens SET revoked_at = ?, replaced_by = ? WHERE token_id = ?",
                        (now_iso, new_id, row["token_id"]),
                    )
                    conn.execute(
                        """
                        INSERT INTO refresh_tokens (
                            token_id, user_id, token_hash, family_id, expires_at, revoked_at, replaced_by, created_at
                        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)
                        """,
                        (new_id, row["user_id"], new_hash, row["family_id"], new_exp_iso, now_iso),
                    )
                    user = {
                        "user_id": row["user_id"],
                        "email": row["email"],
                        "role": row["role"] or "user",
                    }

        if error_msg:
            raise AuthTokenError(error_msg)

        access_token, expires_in, _ = self.create_access_token(user)
        return {
            "access_token": access_token,
            "token_type": "bearer",
            "expires_in": expires_in,
            "refresh_token": new_raw,
            "refresh_expires_in": refresh_ttl,
            "user": user,
        }

    def revoke_credentials(
        self,
        raw_refresh_token: Optional[str] = None,
        access_token: Optional[str] = None,
    ) -> None:
        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.isoformat()

        decoded_access: Optional[Dict[str, Any]] = None
        if access_token:
            try:
                decoded_access = self.decode_access_token(access_token)
            except AuthTokenError:
                decoded_access = None

        with db_manager.transaction() as conn:
            conn.execute("DELETE FROM revoked_tokens WHERE expires_at <= ?", (now_iso,))

            if raw_refresh_token:
                token_hash = hash_refresh_token(raw_refresh_token.strip())
                row = conn.execute(
                    "SELECT family_id FROM refresh_tokens WHERE token_hash = ?",
                    (token_hash,),
                ).fetchone()
                if row:
                    conn.execute(
                        "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?",
                        (now_iso, row["family_id"]),
                    )

            if decoded_access:
                exp_iso = datetime.fromtimestamp(
                    decoded_access["exp"], tz=timezone.utc
                ).isoformat()
                conn.execute(
                    """
                    INSERT INTO revoked_tokens (jti, user_id, expires_at, revoked_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(jti) DO NOTHING
                    """,
                    (decoded_access["jti"], decoded_access["user_id"], exp_iso, now_iso),
                )


auth_service = AuthService()
