from __future__ import annotations

import asyncio
import datetime
import hashlib
import mimetypes
import os
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastchat_bot import (
    BotCallbackQuery,
    BotFile,
    BotMessage,
    BotUser,
    encrypt_file_bytes,
    generate_file_key,
    generate_key_pair,
)
from fastchat_bot.crypto import generate_signing_key_pair


def _load_adapter() -> types.ModuleType:
    """Import the plugin as a package without a real Hermes installation.

    The helpers under test do not need the gateway; the class definition only
    needs a minimal set of names from the modules imported at module scope.
    Sibling modules are preloaded under a synthetic package name so the
    relative imports in adapter.py resolve exactly like under Hermes.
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
            self.config = kwargs.get("config")

        def build_source(self, **kwargs: object) -> SimpleNamespace:
            return SimpleNamespace(**kwargs)

    class SendResult:
        def __init__(self, *args: object, **kwargs: object) -> None:
            self.success = bool(kwargs.get("success", False))
            self.message_id = kwargs.get("message_id")
            self.error = kwargs.get("error")

    base.BasePlatformAdapter = BasePlatformAdapter
    base.ExecApprovalPrompt = SimpleNamespace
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

    plugin_dir = Path(__file__).resolve().parents[1]
    package_name = "fastchat_plugin"
    package = types.ModuleType(package_name)
    package.__path__ = [str(plugin_dir)]
    sys.modules[package_name] = package
    for module_name in ("_sdk", "support", "storage", "approvals", "tools", "dispatch", "adapter"):
        fullname = f"{package_name}.{module_name}"
        spec = importlib.util.spec_from_file_location(
            fullname, plugin_dir / f"{module_name}.py"
        )
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load the Fast Chat {module_name} module")
        module = importlib.util.module_from_spec(spec)
        sys.modules[fullname] = module
        spec.loader.exec_module(module)
    return sys.modules[f"{package_name}.adapter"]


class ApprovalClient:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str, object]] = []
        self.answered: list[tuple[str, str | None]] = []
        self.edited: list[tuple[str, str, str]] = []

    def send_message(
        self, chat_id: str, text: str, *, reply_markup: object = None
    ) -> SimpleNamespace:
        self.sent.append((chat_id, text, reply_markup))
        return SimpleNamespace(message_id="m-approval")

    def answer_callback_query(
        self,
        callback_query_id: str,
        text: str | None = None,
        show_alert: bool = False,
    ) -> None:
        self.answered.append((callback_query_id, text))

    def edit_message_text(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        *,
        reply_markup: object = None,
    ) -> SimpleNamespace:
        self.edited.append((chat_id, message_id, text))
        return SimpleNamespace(message_id=message_id)


class AdapterHelpersTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.adapter = _load_adapter()

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="fastchat-adapter-test-")
        self.home = Path(self._tmp.name)
        storage = sys.modules["fastchat_plugin.storage"]
        storage._get_hermes_home = lambda: str(self.home)
        storage._HERMES_HOME_CACHE = None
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
                raise AssertionError("large-file path must use download_file_to")

            def download_file_to(
                self, file_id: str, destination: str, *, max_bytes: int | None = None
            ) -> int:
                Path(destination).write_bytes(ciphertext)
                return len(ciphertext)

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: True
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
            date=datetime.datetime.now(datetime.timezone.utc).isoformat(),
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

    def test_send_document_streams_path_without_50mb_cap(self) -> None:
        path = self.home / "build.tar.gz"
        with open(path, "wb") as handle:
            handle.truncate(60 * 1024 * 1024)  # sparse file > old 50 MiB cap

        class FakeClient:
            def __init__(self) -> None:
                self.files: list[dict[str, object]] = []

            def send(
                self, chat_id: str, text: str, *, files: list[dict[str, object]]
            ) -> SimpleNamespace:
                self.files = files
                return SimpleNamespace(message_id="m1")

        client = FakeClient()
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._client = client
        result = asyncio.run(
            adapter.send_document(
                "c1", str(path), caption="build", file_name="build.tar.gz"
            )
        )
        self.assertTrue(result.success, result.error)
        self.assertEqual(
            client.files,
            [
                {
                    "path": str(path),
                    "name": "build.tar.gz",
                    "mime_type": mimetypes.guess_type("build.tar.gz")[0]
                    or "application/octet-stream",
                }
            ],
        )

    def test_encrypted_dispatch_cleans_temp_file_on_decryption_error(self) -> None:
        class FakeClient:
            def download_file_to(
                self,
                file_id: str,
                destination: str,
                *,
                max_bytes: int | None = None,
            ) -> int:
                del max_bytes
                Path(destination).write_bytes(b"not-ciphertext")
                return 14

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: True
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
            from_user=BotUser("user:test", "user", "User", False, "e2ee"),
            text="hello",
            date=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            encrypted=True,
            files=[BotFile("f1", "bad.bin", "application/octet-stream", 14, "hash")],
            file_keys={"hash": generate_file_key()},
            file_meta={
                "hash": {
                    "name": "bad.bin",
                    "mimeType": "application/octet-stream",
                    "size": 14,
                }
            },
        )
        with patch.object(tempfile, "tempdir", str(self.home)):
            asyncio.run(adapter._dispatch_message(message))
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].media_urls, [])
        self.assertIn("[file: bad.bin]", events[0].text)
        self.assertEqual(adapter._temp_files, [])
        self.assertEqual(list(self.home.glob("fastchat-*")), [])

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

        with patch.object(
            sys.modules["fastchat_plugin.tools"], "BotClient", FakeClient
        ):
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

    def _approval_prompt(self) -> SimpleNamespace:
        return SimpleNamespace(
            chat_id="c1",
            session_key="s1",
            text="Dangerous command",
            actions=[
                ("Approve", "once", "primary"),
                ("Deny", "deny", "danger"),
            ],
            request_id="req-1",
            metadata=None,
        )

    def _install_approval_stub(self, result: int = 1) -> list[dict[str, object]]:
        calls: list[dict[str, object]] = []
        previous = {
            name: sys.modules.get(name)
            for name in ("approval", "approval.gate")
        }

        def restore() -> None:
            for name, value in previous.items():
                if value is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = value

        self.addCleanup(restore)
        approval = types.ModuleType("approval")
        approval.__path__ = []
        gate = types.ModuleType("approval.gate")

        def resolve(
            session_key: str,
            choice: str,
            request_id: str,
            *,
            actor_id: str = "",
            extra: object = None,
        ) -> int:
            calls.append(
                {
                    "session_key": session_key,
                    "choice": choice,
                    "request_id": request_id,
                    "actor_id": actor_id,
                    "extra": extra,
                }
            )
            return result

        gate.resolve_gateway_approval_card = resolve
        approval.gate = gate
        sys.modules["approval"] = approval
        sys.modules["approval.gate"] = gate
        return calls

    def _approval_setup(self) -> tuple[object, ApprovalClient, str]:
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: True
        client = ApprovalClient()
        adapter._client = client
        asyncio.run(adapter._send_exec_approval_prompt(self._approval_prompt()))
        return adapter, client, next(iter(adapter._approval_prompts))

    def test_approval_callback_rejects_unknown_choice(self) -> None:
        adapter, client, approval_id = self._approval_setup()
        calls = self._install_approval_stub()

        callback = BotCallbackQuery(
            id="cb-unknown",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data=f"ea:delete:{approval_id}",
        )
        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(client.answered, [("cb-unknown", "Invalid approval action")])
        self.assertIn(approval_id, adapter._approval_prompts)

    def test_approval_callback_rejects_message_id_mismatch(self) -> None:
        adapter, client, approval_id = self._approval_setup()
        calls = self._install_approval_stub()

        callback = BotCallbackQuery(
            id="cb-wrong-message",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="another-message",
            chat_id="c1",
            data=f"ea:once:{approval_id}",
        )
        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(
            client.answered,
            [("cb-wrong-message", "Approval belongs to another chat or message")],
        )
        self.assertIn(approval_id, adapter._approval_prompts)

    def test_approval_callback_rejects_unauthorized_sender(self) -> None:
        adapter, client, approval_id = self._approval_setup()
        adapter._is_sender_authorized = lambda *_args, **_kwargs: False
        calls = self._install_approval_stub()

        callback = BotCallbackQuery(
            id="cb-forbidden",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data=f"ea:once:{approval_id}",
        )
        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(
            client.answered, [("cb-forbidden", "Not allowed to approve")]
        )
        self.assertIn(approval_id, adapter._approval_prompts)

    def test_undecryptable_callback_is_acknowledged(self) -> None:
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        client = ApprovalClient()
        adapter._client = client
        calls = self._install_approval_stub()
        callback = BotCallbackQuery(
            id="cb-secret",
            from_user=BotUser("user:test", "user", "User", False, "e2ee"),
            message_id="m-approval",
            chat_id="c1",
            data="fcbenc:broken",
            undecryptable=True,
        )

        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(client.answered, [("cb-secret", None)])

    def test_approval_resolution_error_is_reported(self) -> None:
        adapter, client, approval_id = self._approval_setup()
        gate = types.ModuleType("approval.gate")

        def fail(*_args: object, **_kwargs: object) -> int:
            raise RuntimeError("gate down")

        gate.resolve_gateway_approval_card = fail
        approval = types.ModuleType("approval")
        approval.__path__ = []
        approval.gate = gate
        sys.modules["approval"] = approval
        sys.modules["approval.gate"] = gate
        self.addCleanup(sys.modules.pop, "approval.gate", None)
        self.addCleanup(sys.modules.pop, "approval", None)

        callback = BotCallbackQuery(
            id="cb-fail",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data=f"ea:once:{approval_id}",
        )
        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(client.answered, [("cb-fail", "Approval failed")])
        self.assertNotIn(approval_id, adapter._approval_prompts)

    def test_approval_pending_is_capped(self) -> None:
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._client = ApprovalClient()

        for _ in range(self.adapter._APPROVAL_MAX_PENDING + 1):
            asyncio.run(
                adapter._send_exec_approval_prompt(self._approval_prompt())
            )

        self.assertEqual(
            len(adapter._approval_prompts),
            self.adapter._APPROVAL_MAX_PENDING,
        )

    def test_exec_approval_card_limits(self) -> None:
        self.assertEqual(self.adapter.FastChatAdapter.MAX_MESSAGE_LENGTH, 10000)
        self.assertEqual(self.adapter.FastChatAdapter._EA_CARD_CAP, 10000)
        self.assertEqual(self.adapter.FastChatAdapter._EA_REASON_BUDGET, 0)
        self.assertTrue(
            self.adapter.FastChatAdapter.supports_exec_approval_buttons()
        )

    def test_long_outgoing_message_is_split_without_losing_text(self) -> None:
        class ChunkClient:
            def __init__(self) -> None:
                self.sent: list[str] = []

            def send_message(
                self,
                chat_id: str,
                text: str,
                *,
                reply_markup: object = None,
            ) -> SimpleNamespace:
                self.sent.append(text)
                return SimpleNamespace(message_id=f"m-{len(self.sent)}")

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        client = ChunkClient()
        adapter._client = client
        content = "".join(f"line {index:04d} " + "x" * 80 + "\n" for index in range(200))

        result = asyncio.run(adapter.send("c1", content))

        self.assertTrue(result.success)
        self.assertEqual(result.message_id, f"m-{len(client.sent)}")
        self.assertGreater(len(client.sent), 1)
        self.assertTrue(all(len(chunk) <= 10000 for chunk in client.sent))
        self.assertEqual("".join(client.sent), content)

    def test_approval_card_edit_keeps_result_within_message_limit(self) -> None:
        class EditClient:
            def __init__(self) -> None:
                self.edited: str | None = None

            def edit_message_text(
                self,
                chat_id: str,
                message_id: str,
                text: str,
                *,
                reply_markup: object = None,
            ) -> SimpleNamespace:
                self.edited = text
                return SimpleNamespace(message_id=message_id)

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        client = EditClient()
        adapter._client = client
        pending = self.adapter._PendingApproval(
            chat_id="c1",
            choices=("once", "deny"),
            message_id="m-1",
            session_key="s1",
            request_id="req-1",
            text="x" * 10000,
        )

        asyncio.run(adapter._edit_approval_card(pending, "Approved"))

        self.assertIsNotNone(client.edited)
        self.assertEqual(len(client.edited), 10000)
        self.assertTrue(client.edited.endswith("\n\nApproved"))

    def test_approval_result_can_be_localized(self) -> None:
        adapter, client, approval_id = self._approval_setup()
        self._install_approval_stub()

        callback = BotCallbackQuery(
            id="cb-ru",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data=f"ea:once:{approval_id}",
        )
        with patch.object(
            sys.modules["fastchat_plugin.approvals"],
            "_approval_language",
            return_value="ru",
        ):
            asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(adapter._approval_prompts, {})
        self.assertTrue(
            client.answered[0][1].startswith(
                "\u041e\u0434\u043e\u0431\u0440\u0435\u043d\u043e"
            )
        )

    def test_exec_approval_sends_inline_keyboard(self) -> None:
        class FakeClient:
            def __init__(self) -> None:
                self.sent: tuple[str, str, object] | None = None

            def send_message(
                self,
                chat_id: str,
                text: str,
                *,
                reply_markup: object = None,
            ) -> SimpleNamespace:
                self.sent = (chat_id, text, reply_markup)
                return SimpleNamespace(message_id="m-approval")

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        client = FakeClient()
        adapter._client = client

        result = asyncio.run(
            adapter._send_exec_approval_prompt(self._approval_prompt())
        )

        self.assertTrue(result.success)
        self.assertEqual(result.message_id, "m-approval")
        self.assertIsNotNone(client.sent)
        markup = client.sent[2]
        rows = markup["inline_keyboard"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(
            [button["callback_data"].split(":")[1] for button in rows[0]],
            ["once", "deny"],
        )
        self.assertEqual(len(adapter._approval_prompts), 1)

    def test_exec_approval_callback_resolves_and_edits_the_card(self) -> None:
        class FakeClient:
            def __init__(self) -> None:
                self.answered: list[tuple[str, str | None]] = []
                self.edited: tuple[str, str, str] | None = None

            def send_message(
                self,
                chat_id: str,
                text: str,
                *,
                reply_markup: object = None,
            ) -> SimpleNamespace:
                return SimpleNamespace(message_id="m-approval")

            def answer_callback_query(
                self,
                callback_query_id: str,
                text: str | None = None,
                show_alert: bool = False,
            ) -> None:
                self.answered.append((callback_query_id, text))

            def edit_message_text(
                self,
                chat_id: str,
                message_id: str,
                text: str,
                *,
                reply_markup: object = None,
            ) -> SimpleNamespace:
                self.edited = (chat_id, message_id, text)
                return SimpleNamespace(message_id=message_id)

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: True
        client = FakeClient()
        adapter._client = client
        asyncio.run(adapter._send_exec_approval_prompt(self._approval_prompt()))
        approval_id = next(iter(adapter._approval_prompts))
        calls = self._install_approval_stub()
        callback = BotCallbackQuery(
            id="cb-1",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data=f"ea:once:{approval_id}",
        )

        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["session_key"], "s1")
        self.assertEqual(calls[0]["choice"], "once")
        self.assertEqual(calls[0]["request_id"], "req-1")
        self.assertEqual(calls[0]["actor_id"], "user:test")
        self.assertIs(calls[0]["extra"], adapter.config.extra)
        self.assertEqual(client.answered[0][0], "cb-1")
        self.assertIsNotNone(client.edited)
        self.assertIn("Approve", client.edited[2])
        self.assertEqual(adapter._approval_prompts, {})

    def test_approval_callback_from_another_chat_does_not_resolve(self) -> None:
        class FakeClient:
            def __init__(self) -> None:
                self.answered: list[str] = []

            def send_message(
                self,
                chat_id: str,
                text: str,
                *,
                reply_markup: object = None,
            ) -> SimpleNamespace:
                return SimpleNamespace(message_id="m-approval")

            def answer_callback_query(
                self,
                callback_query_id: str,
                text: str | None = None,
                show_alert: bool = False,
            ) -> None:
                self.answered.append(callback_query_id)

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        client = FakeClient()
        adapter._client = client
        asyncio.run(adapter._send_exec_approval_prompt(self._approval_prompt()))
        approval_id = next(iter(adapter._approval_prompts))
        calls = self._install_approval_stub()
        callback = BotCallbackQuery(
            id="cb-2",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c2",
            data=f"ea:deny:{approval_id}",
        )

        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(client.answered, ["cb-2"])
        self.assertIn(approval_id, adapter._approval_prompts)

    def test_unknown_approval_callback_is_acknowledged(self) -> None:
        class FakeClient:
            def __init__(self) -> None:
                self.answered: list[tuple[str, str | None]] = []

            def answer_callback_query(
                self,
                callback_query_id: str,
                text: str | None = None,
                show_alert: bool = False,
            ) -> None:
                self.answered.append((callback_query_id, text))

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        client = FakeClient()
        adapter._client = client
        calls = self._install_approval_stub()
        callback = BotCallbackQuery(
            id="cb-3",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data="ea:once:404",
        )

        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(client.answered, [("cb-3", "Approval expired")])

    def test_approval_callback_without_auth_hook_fails_closed(self) -> None:
        adapter, client, approval_id = self._approval_setup()
        del adapter._is_sender_authorized
        calls = self._install_approval_stub()
        callback = BotCallbackQuery(
            id="cb-no-hook",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            message_id="m-approval",
            chat_id="c1",
            data=f"ea:once:{approval_id}",
        )

        asyncio.run(adapter._dispatch_callback(callback))

        self.assertEqual(calls, [])
        self.assertEqual(client.answered, [("cb-no-hook", "Approval failed")])
        self.assertIn(approval_id, adapter._approval_prompts)

    def test_unauthorized_sender_is_dropped_before_attachment_download(self) -> None:
        class FakeClient:
            def download_file_to(self, *args: object, **kwargs: object) -> int:
                raise AssertionError("unauthorized sender must not download files")

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: False
        adapter._client = FakeClient()
        adapter._message_handler = object()
        events: list[object] = []

        async def handle_message(event: object) -> None:
            events.append(event)

        adapter.handle_message = handle_message
        message = BotMessage(
            message_id="m1",
            chat_id="c1",
            from_user=BotUser("user:test", "user", "User", False, "e2ee"),
            text="hello",
            date=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            files=[BotFile("f1", "a.txt", "text/plain", 1, "")],
        )

        asyncio.run(adapter._dispatch_message(message))

        self.assertEqual(events, [])
        self.assertEqual(self.adapter._CHAT_CREDENTIALS, {})

    def test_message_without_auth_hook_is_dropped(self) -> None:
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._client = object()
        adapter._message_handler = object()
        events: list[object] = []

        async def handle_message(event: object) -> None:
            events.append(event)

        adapter.handle_message = handle_message
        message = BotMessage(
            message_id="m1",
            chat_id="c1",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            text="hello",
            date=datetime.datetime.now(datetime.timezone.utc).isoformat(),
        )

        asyncio.run(adapter._dispatch_message(message))
        self.assertEqual(events, [])
        self.assertEqual(self.adapter._CHAT_CREDENTIALS, {})

    def test_stale_message_is_dropped(self) -> None:
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: True
        adapter._client = object()
        adapter._message_handler = object()
        events: list[object] = []

        async def handle_message(event: object) -> None:
            events.append(event)

        adapter.handle_message = handle_message
        message = BotMessage(
            message_id="m1",
            chat_id="c1",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            text="old backlog",
            date="2020-01-01T00:00:00+00:00",
        )

        asyncio.run(adapter._dispatch_message(message))
        self.assertEqual(events, [])

    def test_attachments_pass_max_bytes_and_failed_dispatch_cleans_up(self) -> None:
        class FakeClient:
            def __init__(self) -> None:
                self.max_bytes: list[int | None] = []

            def download_file_to(
                self,
                file_id: str,
                destination: str,
                *,
                max_bytes: int | None = None,
            ) -> int:
                self.max_bytes.append(max_bytes)
                Path(destination).write_bytes(b"abc")
                return 3

        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._is_sender_authorized = lambda *_args, **_kwargs: True
        client = FakeClient()
        adapter._client = client
        adapter._message_handler = object()

        async def handle_message(event: object) -> None:
            raise RuntimeError("handler failed")

        adapter.handle_message = handle_message
        message = BotMessage(
            message_id="m1",
            chat_id="c1",
            from_user=BotUser("user:test", "user", "User", False, "server"),
            text="hello",
            date=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            files=[BotFile("f1", "a.txt", "text/plain", 3, "")],
        )
        dispatch = sys.modules["fastchat_plugin.dispatch"]
        with (
            patch.object(tempfile, "tempdir", str(self.home)),
            self.assertRaises(RuntimeError),
        ):
            asyncio.run(adapter._dispatch_message(message))
        self.assertEqual(client.max_bytes, [dispatch._MAX_ATTACHMENT_BYTES])
        self.assertEqual(adapter._temp_files, [])
        self.assertEqual(list(self.home.glob("fastchat-*")), [])

    def test_only_known_chat_fallback_expires(self) -> None:
        storage = sys.modules["fastchat_plugin.storage"]
        storage._remember_chat_credentials(
            "c1", "token", "https://chat.example", "bot", "user"
        )
        self.assertEqual(storage._only_known_chat(), "c1")
        storage._CHAT_CREDENTIALS["c1"] = (
            "token",
            "https://chat.example",
            "bot",
            "user",
            time.monotonic() - storage._CHAT_CREDENTIALS_TTL_SECONDS - 1,
        )
        self.assertEqual(storage._only_known_chat(), "")

    def test_validate_config_requires_https_outside_loopback(self) -> None:
        self.assertFalse(
            self.adapter.validate_config(
                SimpleNamespace(
                    extra={"token": "t", "base_url": "http://chat.example"}
                )
            )
        )
        self.assertTrue(
            self.adapter.validate_config(
                SimpleNamespace(
                    extra={"token": "t", "base_url": "https://chat.example"}
                )
            )
        )
        self.assertTrue(
            self.adapter.validate_config(
                SimpleNamespace(
                    extra={"token": "t", "base_url": "http://localhost:8080"}
                )
            )
        )

    def test_send_image_rejects_private_addresses_before_connecting(self) -> None:
        adapter = self.adapter.FastChatAdapter(SimpleNamespace(extra={}))
        adapter._client = object()
        result = asyncio.run(
            adapter.send_image("c1", "http://127.0.0.1/secret.png")
        )
        self.assertFalse(result.success)
        self.assertIn("not publicly routable", str(result.error))


if __name__ == "__main__":
    unittest.main()
