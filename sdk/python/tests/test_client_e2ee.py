from __future__ import annotations

import unittest
from unittest.mock import ANY, patch

from fastchat_bot import BotAPIError, BotClient, DeviceKey, generate_key_pair
from fastchat_bot.crypto import (
    decrypt_channel_content,
    encrypt_content,
    generate_signing_key_pair,
)


class EncryptedClientTests(unittest.TestCase):
    def test_incoming_update_is_decrypted_and_reply_is_encrypted(self) -> None:
        bot_key = generate_key_pair()
        user_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        client._chat_users["c1"] = "user:test"

        user_identity = generate_signing_key_pair()
        ciphertext, payload = encrypt_content(
            {"text": "secret"},
            [DeviceKey("bot:test", bot_key.public_key, 1)],
            sender_key=user_key,
            identity_key=user_identity,
            binding={"chatId": "c1", "messageId": "m1", "fromId": "user:test"},
        )
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [
                    {
                        "update_id": 1,
                        "message": {
                            "message_id": "m1",
                            "chat_id": "c1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "text": ciphertext,
                            "encrypted": True,
                            "encrypted_payload": payload,
                            "date": "2026-01-01T00:00:00Z",
                        },
                    }
                ]
            if path == "/api/bot-api/getUserDeviceKeys":
                return [{"id": "user:test", "publicKey": user_key.public_key, "keyVersion": 1}]
            if path == "/api/bot-api/sendMessage":
                sent.append(body or {})
                return {
                    "message_id": "m2",
                    "chat_id": "c1",
                    "from": {
                        "id": "bot:test",
                        "username": "bot",
                        "display_name": "Bot",
                        "is_bot": True,
                    },
                    "text": (body or {}).get("text", ""),
                    "date": "2026-01-01T00:00:00Z",
                }
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
            reply = client.send_message("c1", "pong")

        self.assertEqual(updates[0].message.text, "secret")
        self.assertEqual(reply.text, "pong")
        self.assertTrue(sent)
        self.assertTrue(sent[0]["encrypted"])
        self.assertNotEqual(sent[0]["text"], "pong")
        self.assertIn("encrypted_payload", sent[0])


    def test_enable_e2ee_accepts_pre_generated_keys(self) -> None:
        client = BotClient("token")
        encryption_key = generate_key_pair()
        identity_key = generate_signing_key_pair()

        with patch.object(client, "_request", return_value={}) as request:
            keys = client.enable_e2ee(
                encryption_key=encryption_key,
                identity_key=identity_key,
            )

        self.assertIs(keys.encryption_key, encryption_key)
        self.assertIs(keys.identity_key, identity_key)
        self.assertEqual(client.encryption_key, encryption_key)
        self.assertEqual(client.identity_key, identity_key)
        request.assert_called_once_with(
            "PUT",
            "/api/bot-api/encryption-key",
            {
                "publicKey": encryption_key.public_key,
                "identityPublicKey": identity_key.public_key,
                "keyIdentitySig": ANY,
            },
        )

    def test_enable_e2ee_rejects_a_half_pair(self) -> None:
        client = BotClient("token")
        with self.assertRaises(ValueError):
            client.enable_e2ee(encryption_key=generate_key_pair())

    def test_enable_e2ee_retries_the_same_keys_after_a_failed_put(self) -> None:
        client = BotClient("token")
        encryption_key = generate_key_pair()
        identity_key = generate_signing_key_pair()

        with patch.object(
            client, "_request", side_effect=BotAPIError("temporary failure")
        ), self.assertRaises(BotAPIError):
            client.enable_e2ee(
                encryption_key=encryption_key,
                identity_key=identity_key,
            )

        self.assertIsNone(client.encryption_key)
        self.assertIsNone(client.identity_key)

        with patch.object(client, "_request", return_value={}) as request:
            keys = client.enable_e2ee()

        self.assertIs(keys.encryption_key, encryption_key)
        request.assert_called_once_with(
            "PUT",
            "/api/bot-api/encryption-key",
            {
                "publicKey": encryption_key.public_key,
                "identityPublicKey": identity_key.public_key,
                "keyIdentitySig": ANY,
            },
        )

    def test_e2ee_plaintext_downgrade_is_marked_and_callback_rejected(self) -> None:
        bot_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [
                    {
                        "update_id": 1,
                        "message": {
                            "message_id": "m1",
                            "chat_id": "c1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "text": "downgraded",
                            "date": "2026-01-01T00:00:00Z",
                        },
                    },
                    {
                        "update_id": 2,
                        "callback_query": {
                            "id": "q1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "message_id": "m1",
                            "chat_id": "c1",
                            "data": "approve",
                        },
                    },
                ]
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
        self.assertTrue(updates[0].message.unencrypted)
        self.assertTrue(updates[1].callback_query.undecryptable)
        self.assertEqual(
            updates[1].callback_query.undecryptable_reason, "plaintext-callback"
        )

    def test_authenticated_callback_round_trip(self) -> None:
        from fastchat_bot.crypto import encrypt_reply_markup

        bot_key = generate_key_pair()
        bot_identity = generate_signing_key_pair()
        markup = encrypt_reply_markup(
            {"inline_keyboard": [[{"text": "Yes", "callback_data": "approve"}]]},
            bot_key.public_key,
            identity_key=bot_identity,
            binding={"chatId": "c1", "messageId": "m1"},
        )
        self.assertIsNotNone(markup)
        data = markup["inline_keyboard"][0][0]["callback_data"]
        self.assertTrue(data.startswith("fcbenc:v2:"))
        client = BotClient(
            "token",
            encryption_key=bot_key,
            identity_key=bot_identity,
        )
        client._mode = "e2ee"
        client._bot_id = "bot:test"

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [
                    {
                        "update_id": 1,
                        "callback_query": {
                            "id": "q1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "message_id": "m1",
                            "chat_id": "c1",
                            "data": data,
                        },
                    }
                ]
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
        self.assertFalse(updates[0].callback_query.undecryptable)
        self.assertEqual(updates[0].callback_query.data, "approve")

    def test_peer_pins_persist_and_changes_fail_closed(self) -> None:
        bot_key = generate_key_pair()
        bot_identity = generate_signing_key_pair()
        user_key = generate_key_pair()
        user_identity = generate_signing_key_pair()
        attacker_identity = generate_signing_key_pair()
        pin_snapshots: list[dict] = []
        changed_events: list[dict] = []
        current_message: dict = {}

        client = BotClient(
            "token",
            encryption_key=bot_key,
            identity_key=bot_identity,
            on_peer_identity_pins=pin_snapshots.append,
            on_peer_identity_changed=changed_events.append,
        )
        client._mode = "e2ee"
        client._bot_id = "bot:test"

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [{"update_id": 1, "message": current_message}]
            raise AssertionError(path)

        def make_message(message_id: str, identity_key) -> dict:
            ciphertext, payload = encrypt_content(
                {"text": "hello"},
                [DeviceKey("bot:test", bot_key.public_key, 1)],
                sender_key=user_key,
                identity_key=identity_key,
                binding={
                    "chatId": "c1",
                    "messageId": message_id,
                    "fromId": "user:test",
                },
            )
            return {
                "message_id": message_id,
                "chat_id": "c1",
                "from": {
                    "id": "user:test",
                    "username": "user",
                    "display_name": "User",
                    "is_bot": False,
                },
                "text": ciphertext,
                "encrypted": True,
                "encrypted_payload": payload,
                "date": "2026-01-01T00:00:00Z",
            }

        current_message = make_message("m1", user_identity)
        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
        self.assertEqual(updates[0].message.text, "hello")
        self.assertEqual(
            pin_snapshots[-1]["user:test"],
            {
                "identityKey": user_identity.public_key,
                "senderKey": user_key.public_key,
            },
        )

        current_message = make_message("m2", attacker_identity)
        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
        self.assertTrue(updates[0].message.undecryptable)
        self.assertEqual(
            updates[0].message.undecryptable_reason, "identity-key-changed"
        )
        self.assertEqual(changed_events[-1]["reason"], "identity-key-changed")
        self.assertEqual(
            changed_events[-1]["newKey"], attacker_identity.public_key
        )

        attacker_device = generate_key_pair()
        send_changed: list[dict] = []
        sender = BotClient(
            "token",
            encryption_key=bot_key,
            identity_key=bot_identity,
            peer_identity_pins={
                "user:test": {
                    "identityKey": user_identity.public_key,
                    "senderKey": user_key.public_key,
                }
            },
            on_peer_identity_changed=send_changed.append,
        )
        sender._mode = "e2ee"
        sender._bot_id = "bot:test"
        sender._chat_users["c1"] = "user:test"

        def fake_send(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUserDeviceKeys":
                return [
                    {
                        "id": "user:test",
                        "publicKey": attacker_device.public_key,
                        "keyVersion": 1,
                    }
                ]
            if path == "/api/bot-api/sendMessage":
                return {
                    "message_id": "m3",
                    "chat_id": "c1",
                    "from": {
                        "id": "bot:test",
                        "username": "bot",
                        "display_name": "Bot",
                        "is_bot": True,
                    },
                    "text": "x",
                    "date": "2026-01-01T00:00:00Z",
                }
            raise AssertionError(path)

        with (
            patch.object(sender, "_request", side_effect=fake_send),
            self.assertRaises(BotAPIError),
        ):
            sender.send_message("c1", "hi")
        self.assertEqual(send_changed[-1]["reason"], "device-key-changed")

    def test_malformed_callback_does_not_kill_polling(self) -> None:
        bot_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client._bot_id = "bot:test"

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUpdates":
                return [
                    {
                        "update_id": 2,
                        "callback_query": {
                            "id": "q1",
                            "from": {
                                "id": "user:test",
                                "username": "user",
                                "display_name": "User",
                                "is_bot": False,
                            },
                            "message_id": "m1",
                            "chat_id": "c1",
                            "data": "fcbenc:not-a-sealed-box",
                        },
                    }
                ]
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            updates = client.get_updates()
        self.assertTrue(updates[0].callback_query.undecryptable)
        self.assertEqual(client._chat_users["c1"], "user:test")

    def test_encrypted_callback_answer_and_file_rejection(self) -> None:
        bot_key = generate_key_pair()
        user_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        client._callback_contexts["q1"] = ("c1", "m1", "user:test")
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUserDeviceKeys":
                return [{"id": "user:test", "publicKey": user_key.public_key, "keyVersion": 1}]
            if path == "/api/bot-api/answerCallbackQuery":
                sent.append(body or {})
                return {}
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            client.answer_callback_query("q1", "done")
            with self.assertRaises(BotAPIError):
                client.send_file("c1", "f1")

        self.assertTrue(sent[0]["encrypted"])
        self.assertNotEqual(sent[0]["text"], "done")
        self.assertIn("encrypted_payload", sent[0])

    def test_send_channel_message_publishes_key_and_posts_v4(self) -> None:
        bot_key = generate_key_pair()
        owner_key = generate_key_pair()
        sub_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        published: list[dict] = []
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getMyChannels":
                return [
                    {
                        "id": "chan-1",
                        "type": "channel",
                        "ownerId": "owner:test",
                        "encryptionMode": "e2ee",
                        "members": [
                            {"id": "owner:test", "role": "owner"},
                            {"id": "bot:test", "role": "admin"},
                            {"id": "sub:test", "role": "subscriber"},
                        ],
                    }
                ]
            if path == "/api/bot-api/getChannelKeys":
                return []
            if path == "/api/bot-api/getChannelDeviceKeys":
                return [
                    {"userId": "owner:test", "keys": [{"id": "owner:test", "publicKey": owner_key.public_key, "keyVersion": 1}]},
                    {"userId": "bot:test", "keys": [{"id": "bot:test", "publicKey": bot_key.public_key, "keyVersion": 1}]},
                    {"userId": "sub:test", "keys": [{"id": "sub:test", "publicKey": sub_key.public_key, "keyVersion": 1}]},
                ]
            if path == "/api/bot-api/channel-key":
                published.append(body or {})
                return {}
            if path == "/api/bot-api/sendMessage":
                sent.append(body or {})
                return {
                    "message_id": (body or {}).get("id", "m1"),
                    "chat_id": "chan-1",
                    "from": {
                        "id": "bot:test",
                        "username": "bot",
                        "display_name": "Bot",
                        "is_bot": True,
                    },
                    "text": (body or {}).get("text", ""),
                    "date": "2026-01-01T00:00:00Z",
                }
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            reply = client.send_channel_message("chan-1", "hello channel")

        self.assertEqual(reply.text, "hello channel")
        self.assertEqual(published[0]["version"], 1)
        self.assertEqual(
            sorted(item["keyId"] for item in published[0]["envelopes"]),
            ["bot:test", "owner:test"],
        )
        self.assertTrue(sent[0]["encrypted"])
        payload = sent[0]["encrypted_payload"]
        self.assertIn('"v":4', payload)
        self.assertNotIn("senderKey", payload)
        opened = decrypt_channel_content(
            sent[0]["text"],
            payload,
            "sub:test",
            sub_key,
            {"chatId": "chan-1", "messageId": sent[0]["id"], "fromId": "bot:test"},
        )
        self.assertEqual(opened["text"], "hello channel")

    def test_send_channel_message_with_encrypted_file(self) -> None:
        import hashlib

        bot_key = generate_key_pair()
        owner_key = generate_key_pair()
        sub_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        sent: list[dict] = []
        uploads: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getMyChannels":
                return [
                    {
                        "id": "chan-files",
                        "type": "channel",
                        "ownerId": "owner:test",
                        "encryptionMode": "e2ee",
                        "members": [
                            {"id": "owner:test", "role": "owner"},
                            {"id": "bot:test", "role": "admin"},
                            {"id": "sub:test", "role": "subscriber"},
                        ],
                    }
                ]
            if path == "/api/bot-api/getChannelKeys":
                return []
            if path == "/api/bot-api/getChannelDeviceKeys":
                return [
                    {"userId": "owner:test", "keys": [{"id": "owner:test", "publicKey": owner_key.public_key, "keyVersion": 1}]},
                    {"userId": "bot:test", "keys": [{"id": "bot:test", "publicKey": bot_key.public_key, "keyVersion": 1}]},
                    {"userId": "sub:test", "keys": [{"id": "sub:test", "publicKey": sub_key.public_key, "keyVersion": 1}]},
                ]
            if path == "/api/bot-api/channel-key":
                return {}
            if path == "/api/bot-api/uploadFile":
                uploads.append(kwargs)
                return {
                    "file": {
                        "id": "f1",
                        "originalName": "encrypted",
                        "mimeType": "application/octet-stream",
                        "size": kwargs.get("content_length", 0),
                    }
                }
            if path == "/api/bot-api/sendMessage":
                sent.append(body or {})
                return {
                    "message_id": (body or {}).get("id", "m1"),
                    "chat_id": "chan-files",
                    "from": {"id": "bot:test", "username": "bot", "display_name": "Bot", "is_bot": True},
                    "text": (body or {}).get("text", ""),
                    "date": "2026-01-01T00:00:00Z",
                }
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            reply = client.send_channel_message(
                "chan-files",
                "Build 42",
                files=[
                    {
                        "data": b"build artifact",
                        "name": "build.tar.gz",
                        "mime_type": "application/gzip",
                    }
                ],
            )

        self.assertEqual(reply.text, "Build 42")
        self.assertEqual(uploads[0]["content_type"].split(";", 1)[0], "multipart/form-data")
        self.assertEqual(sent[0]["files"], [{"id": "f1"}])
        opened = decrypt_channel_content(
            sent[0]["text"],
            sent[0]["encrypted_payload"],
            "sub:test",
            sub_key,
            {"chatId": "chan-files", "messageId": sent[0]["id"], "fromId": "bot:test"},
        )
        file_hash = hashlib.sha256(b"build artifact").hexdigest()
        self.assertEqual(opened["fileMeta"][file_hash], {
            "mimeType": "application/gzip",
            "name": "build.tar.gz",
            "size": 14,
        })
        self.assertIn(file_hash, opened["fileKeys"])
        uploaded = uploads[0]
        raw = uploaded["raw_body"]
        raw_body = raw if isinstance(raw, bytes) else b"".join(raw)
        boundary = uploaded["content_type"].split("boundary=", 1)[1].encode()
        start = raw_body.index(b"FCFILE01")
        end = raw_body.find(b"\r\n--" + boundary, start)
        from fastchat_bot.crypto import FileKey, decrypt_file_bytes

        file_key = opened["fileKeys"][file_hash]
        plain = decrypt_file_bytes(
            raw_body[start:end],
            FileKey(nonce=file_key["nonce"], key=file_key["key"]),
        )
        self.assertEqual(plain, b"build artifact")

    def test_prepare_files_reuses_key_for_duplicate_content(self) -> None:
        import hashlib
        import tempfile
        from pathlib import Path

        from fastchat_bot.crypto import FileKey, decrypt_file_bytes

        client = BotClient("token")
        client._mode = "e2ee"
        bodies: list[tuple[bytes, bytes]] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/uploadFile":
                raw = kwargs["raw_body"]
                boundary = kwargs["content_type"].split("boundary=", 1)[1].encode()
                bodies.append(
                    (raw if isinstance(raw, bytes) else b"".join(raw), boundary)
                )
                return {
                    "file": {
                        "id": f"f{len(bodies)}",
                        "originalName": "encrypted",
                        "mimeType": "application/octet-stream",
                        "size": kwargs.get("content_length", 0),
                    }
                }
            raise AssertionError(path)

        with tempfile.TemporaryDirectory() as tmp:
            first = Path(tmp) / "a.bin"
            second = Path(tmp) / "b.bin"
            first.write_bytes(b"duplicate bytes")
            second.write_bytes(b"duplicate bytes")
            with patch.object(client, "_request", side_effect=fake_request):
                ids, keys, _ = client._prepare_files(
                    "e2ee",
                    [
                        {"path": first, "name": "a.bin"},
                        {"path": second, "name": "b.bin"},
                    ],
                )

        data_hash = hashlib.sha256(b"duplicate bytes").hexdigest()
        self.assertEqual(len(ids), 2)
        self.assertEqual(len(keys), 1)
        self.assertIn(data_hash, keys)
        self.assertEqual(len(bodies), 2)
        file_key = keys[data_hash]
        for raw, boundary in bodies:
            start = raw.index(b"FCFILE01")
            end = raw.find(b"\r\n--" + boundary, start)
            plain = decrypt_file_bytes(
                raw[start:end],
                FileKey(nonce=file_key.nonce, key=file_key.key),
            )
            self.assertEqual(plain, b"duplicate bytes")

    def test_prepare_files_reuses_key_for_duplicate_data(self) -> None:
        import hashlib

        from fastchat_bot.crypto import FileKey, decrypt_file_bytes

        client = BotClient("token")
        client._mode = "e2ee"
        bodies: list[tuple[bytes, bytes]] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/uploadFile":
                raw = kwargs["raw_body"]
                boundary = kwargs["content_type"].split("boundary=", 1)[1].encode()
                bodies.append(
                    (raw if isinstance(raw, bytes) else b"".join(raw), boundary)
                )
                return {
                    "file": {
                        "id": f"f{len(bodies)}",
                        "originalName": "encrypted",
                        "mimeType": "application/octet-stream",
                        "size": kwargs.get("content_length", 0),
                    }
                }
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            ids, keys, _ = client._prepare_files(
                "e2ee",
                [
                    {"data": b"same data", "name": "a.bin"},
                    {"data": b"same data", "name": "b.bin"},
                ],
            )
        data_hash = hashlib.sha256(b"same data").hexdigest()
        self.assertEqual(len(ids), 2)
        self.assertEqual(len(keys), 1)
        self.assertIn(data_hash, keys)
        file_key = keys[data_hash]
        for raw, boundary in bodies:
            start = raw.index(b"FCFILE01")
            end = raw.find(b"\r\n--" + boundary, start)
            plain = decrypt_file_bytes(
                raw[start:end],
                FileKey(nonce=file_key.nonce, key=file_key.key),
            )
            self.assertEqual(plain, b"same data")

    def test_edit_channel_message_encrypts_v4_with_same_message_id(self) -> None:
        bot_key = generate_key_pair()
        owner_key = generate_key_pair()
        sub_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        published: list[dict] = []
        edited: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getMyChannels":
                return [
                    {
                        "id": "chan-1",
                        "type": "channel",
                        "ownerId": "owner:test",
                        "encryptionMode": "e2ee",
                        "members": [
                            {"id": "owner:test", "role": "owner"},
                            {"id": "bot:test", "role": "admin"},
                            {"id": "sub:test", "role": "subscriber"},
                        ],
                    }
                ]
            if path == "/api/bot-api/getChannelKeys":
                return []
            if path == "/api/bot-api/getChannelDeviceKeys":
                return [
                    {"userId": "owner:test", "keys": [{"id": "owner:test", "publicKey": owner_key.public_key, "keyVersion": 1}]},
                    {"userId": "bot:test", "keys": [{"id": "bot:test", "publicKey": bot_key.public_key, "keyVersion": 1}]},
                    {"userId": "sub:test", "keys": [{"id": "sub:test", "publicKey": sub_key.public_key, "keyVersion": 1}]},
                ]
            if path == "/api/bot-api/channel-key":
                published.append(body or {})
                return {}
            if path == "/api/bot-api/editMessageText":
                edited.append(body or {})
                return {
                    "message_id": "m-old",
                    "chat_id": "chan-1",
                    "from": {
                        "id": "bot:test",
                        "username": "bot",
                        "display_name": "Bot",
                        "is_bot": True,
                    },
                    "text": (body or {}).get("text", ""),
                    "date": "2026-01-01T00:00:00Z",
                }
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            reply = client.edit_channel_message("chan-1", "m-old", "edited channel")

        self.assertEqual(reply.text, "edited channel")
        self.assertEqual(published[0]["version"], 1)
        self.assertEqual(edited[0]["message_id"], "m-old")
        self.assertTrue(edited[0]["encrypted"])
        payload = edited[0]["encrypted_payload"]
        self.assertIn('"v":4', payload)
        opened = decrypt_channel_content(
            edited[0]["text"],
            payload,
            "sub:test",
            sub_key,
            {"chatId": "chan-1", "messageId": "m-old", "fromId": "bot:test"},
        )
        self.assertEqual(opened["text"], "edited channel")

    def test_edit_message_text_falls_back_to_channel_without_chat_user(self) -> None:
        client = BotClient("token", encryption_key=generate_key_pair())
        client._mode = "e2ee"
        with patch.object(client, "edit_channel_message", return_value=object()) as edit:
            client.edit_message_text("chan-1", "m-old", "edited")
        edit.assert_called_once_with(
            "chan-1", "m-old", "edited", reply_markup=None
        )

    def test_edit_rejects_attachments(self) -> None:
        client = BotClient("token", encryption_key=generate_key_pair())
        with self.assertRaises(BotAPIError):
            client.edit_message_text("c1", "m1", "x", files=["f1"])

    def test_send_encrypted_file_attaches_file(self) -> None:
        bot_key = generate_key_pair()
        user_key = generate_key_pair()
        client = BotClient("token", encryption_key=bot_key)
        client.identity_key = generate_signing_key_pair()
        client._mode = "e2ee"
        client._bot_id = "bot:test"
        client._chat_users["c1"] = "user:test"
        sent: list[dict] = []

        def fake_request(method, path, body=None, **kwargs):
            if path == "/api/bot-api/getUserDeviceKeys":
                return [{"id": "user:test", "publicKey": user_key.public_key, "keyVersion": 1}]
            if path == "/api/bot-api/uploadFile":
                return {"file": {"id": "f1", "originalName": "a.txt", "mimeType": "text/plain", "size": 3, "hash": "h"}}
            if path == "/api/bot-api/sendMessage":
                sent.append(body or {})
                return {"message_id": "m1", "chat_id": "c1", "from": {"id": "bot:test", "username": "b", "display_name": "B", "is_bot": True}, "text": "x", "date": "2026-01-01"}
            raise AssertionError(path)

        with patch.object(client, "_request", side_effect=fake_request):
            client.send_encrypted_file("c1", b"abc", "a.txt", "text/plain")
        self.assertEqual(sent[0]["files"][0]["id"], "f1")
        self.assertTrue(sent[0]["encrypted"])

if __name__ == "__main__":
    unittest.main()
