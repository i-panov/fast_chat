from __future__ import annotations

import asyncio
import hashlib
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastchat_bot import (
    BotFile,
    BotMessage,
    BotUser,
    encrypt_file_bytes,
    generate_file_key,
    generate_key_pair,
)
from fastchat_bot.crypto import generate_signing_key_pair


def _load_adapter() -> types.ModuleType:
    """Import adapter.py without a real Hermes installation.

    The helpers under test do not need the gateway; the class definition only
    needs a minimal set of names from the modules imported at module scope.
    """
    gateway = types.ModuleType("gateway")
    gateway.__path__ = []
    config = types.ModuleType("gateway.config")

    class Platform:
        def __init__(self, value: str) -> None:
            self.value = value

    class PlatformConfig:
        pass

    config.Platform = Platform
    config.PlatformConfig = PlatformConfig

    platforms = types.ModuleType("gateway.platforms")
    platforms.__path__ = []
    base = types.ModuleType("gateway.platforms.base")

    class BasePlatformAdapter:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        def build_source(self, **kwargs: object) -> SimpleNamespace:
            return SimpleNamespace(**kwargs)

    class SendResult:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

    base.BasePlatformAdapter = BasePlatformAdapter
    base.SendResult = SendResult

    event = types.ModuleType("gateway.platforms.event")

    class MessageEvent:
        def __init__(self, **kwargs: object) -> None:
            self.__dict__.update(kwargs)

    class MessageType:
        TEXT = "text"
        PHOTO = "photo"
        VIDEO = "video"
        AUDIO = "audio"
        DOCUMENT = "document"
        LOCATION = "location"

    event.MessageEvent = MessageEvent
    event.MessageType = MessageType

    shared = types.ModuleType("gateway.platforms._shared")
    shared.extra_or_secret = None

    hermes_constants = types.ModuleType("hermes_constants")
    hermes_constants.get_hermes_home = lambda: str(Path.home() / ".hermes")

    sys.modules.update(
        {
            "gateway": gateway,
            "gateway.config": config,
            "gateway.platforms": platforms,
            "gateway.platforms.base": base,
            "gateway.platforms.event": event,
            "gateway.platforms._shared": shared,
            "hermes_constants": hermes_constants,
        }
    )

    import importlib.util

    path = Path(__file__).resolve().parents[1] / "adapter.py"
    spec = importlib.util.spec_from_file_location("fastchat_adapter", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load the Fast Chat adapter module")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class AdapterHelpersTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.adapter = _load_adapter()

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="fastchat-adapter-test-")
        self.home = Path(self._tmp.name)
        self.adapter._get_hermes_home = lambda: str(self.home)
        self.adapter._HERMES_HOME_CACHE = None
        self.adapter._CHAT_CREDENTIALS.clear()

    def tearDown(self) -> None:
        self.adapter._CHAT_CREDENTIALS.clear()
        self._tmp.cleanup()

    def _keys(self) -> tuple[object, object]:
        return generate_key_pair(), generate_signing_key_pair()

    def test_explicit_false_extra_beats_the_default(self) -> None:
        config = SimpleNamespace(extra={"e2ee": False})
        self.assertFalse(
            self.adapter._bool_env_or_extra(
                config, "FASTCHAT_BOT_E2EE", "e2ee", True
            )
        )
        config = SimpleNamespace(extra={"e2ee": "false"})
        self.assertFalse(
            self.adapter._bool_env_or_extra(
                config, "FASTCHAT_BOT_E2EE", "e2ee", True
            )
        )

    def test_absent_boolean_uses_the_default(self) -> None:
        config = SimpleNamespace(extra={})
        with patch.dict(os.environ, {"FASTCHAT_BOT_E2EE": ""}, clear=False):
            self.assertTrue(
                self.adapter._bool_env_or_extra(
                    config, "FASTCHAT_BOT_E2EE", "e2ee", True
                )
            )

    def test_key_store_round_trip_and_permissions(self) -> None:
        encryption_key, identity_key = self._keys()
        path = self.adapter._save_bot_keys(
            "test_bot:test.example", encryption_key, identity_key
        )

        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(path.parent).st_mode & 0o777, 0o700)
        loaded = self.adapter._load_bot_keys("test_bot:test.example")
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded[0].public_key, encryption_key.public_key)
        self.assertEqual(loaded[1].private_key, identity_key.private_key)

    def test_key_store_never_overwrites_an_existing_identity(self) -> None:
        first = self._keys()
        self.adapter._save_bot_keys("test_bot:test.example", *first)

        with self.assertRaises(FileExistsError):
            self.adapter._save_bot_keys("test_bot:test.example", *self._keys())

        loaded = self.adapter._load_bot_keys("test_bot:test.example")
        self.assertEqual(loaded[0].private_key, first[0].private_key)

    def test_key_file_for_another_bot_is_rejected(self) -> None:
        encryption_key, identity_key = self._keys()
        path = self.adapter._save_bot_keys(
            "test_bot:test.example", encryption_key, identity_key
        )
        data = path.read_text()
        path.write_text(data.replace("test_bot:test.example", "other_bot:test.example"))

        self.assertIsNone(self.adapter._load_bot_keys("test_bot:test.example"))

    def test_encrypted_dispatch_decrypts_files(self) -> None:
        plaintext = b"secret bytes"
        file_key = generate_file_key()
        ciphertext = encrypt_file_bytes(plaintext, file_key)
        file_hash = hashlib.sha256(plaintext).hexdigest()

        class FakeClient:
            def download_file(self, file_id: str, max_bytes: int = 0) -> bytes:
                return ciphertext

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._client = FakeClient()
        adapter._bot_id = "test_bot:test.example"
        adapter._message_handler = object()
        events: list[object] = []

        async def handle_message(event: object) -> None:
            events.append(event)

        adapter.handle_message = handle_message
        message = BotMessage(
            message_id="m1",
            chat_id="c1",
            from_user=BotUser(
                "user:test", "user", "User", False, "e2ee"
            ),
            text="hello",
            date="2026-01-01",
            encrypted=True,
            files=[
                BotFile(
                    "f1",
                    "secret.txt",
                    "text/plain",
                    len(plaintext),
                    file_hash,
                )
            ],
            file_keys={file_hash: file_key},
            file_meta={
                file_hash: {
                    "name": "secret.txt",
                    "mimeType": "text/plain",
                    "size": len(plaintext),
                }
            },
        )

        asyncio.run(adapter._dispatch_message(message))

        self.assertEqual(len(events), 1)
        event = events[0]
        self.assertIn("[file: secret.txt]", event.text)
        self.assertEqual(len(event.media_urls), 1)
        self.assertEqual(Path(event.media_urls[0]).read_bytes(), plaintext)
        for path in adapter._temp_files:
            os.unlink(path)

    def test_location_tool_reuses_e2ee_keys_and_recipient(self) -> None:
        encryption_key, identity_key = self._keys()
        self.adapter._save_bot_keys(
            "test_bot:test.example", encryption_key, identity_key
        )
        self.adapter._remember_chat_credentials(
            "c1", "token", "http://fastchat.test", "test_bot:test.example", "user:test"
        )

        class FakeClient:
            last: "FakeClient | None" = None

            def __init__(
                self,
                token: str,
                base_url: str,
                *,
                encryption_key: object = None,
                identity_key: object = None,
            ) -> None:
                self._chat_users: dict[str, str] = {}
                self.encryption_key = encryption_key
                self.identity_key = identity_key
                FakeClient.last = self

            def send_location(
                self, chat_id: str, latitude: float, longitude: float
            ) -> SimpleNamespace:
                return SimpleNamespace(message_id="m1")

        with patch.object(self.adapter, "BotClient", FakeClient):
            result = asyncio.run(
                self.adapter._send_location_tool(
                    {"chat_id": "c1", "latitude": 1.0, "longitude": 2.0}
                )
            )

        self.assertIn('"ok": true', result)
        self.assertIsNotNone(FakeClient.last)
        self.assertEqual(
            FakeClient.last._chat_users, {"c1": "user:test"}
        )
        self.assertEqual(
            FakeClient.last.encryption_key.public_key, encryption_key.public_key
        )


if __name__ == "__main__":
    unittest.main()
