import base64

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.wallet_integration.models import WalletBackup, WalletLink


ADDRESS = "GAB2CB576PHBBPQ5ODORRZ2LYCMWPZGWGCN2KDK7DXOIMZASKUY3QZ6Q"
OTHER_ADDRESS = "GAYJYVAUMI7BY3UBLV5BSKOWYRH5AR6NUFUO4LXGQEJ7SMAUMKAXI7EQ"


def encrypted_record(address=ADDRESS, **overrides):
    record = {
        "version": 1,
        "address": address,
        "kdf": "PBKDF2-SHA256",
        "iterations": 600_000,
        "cipher": "AES-256-GCM",
        "salt": base64.b64encode(b"s" * 16).decode("ascii"),
        "iv": base64.b64encode(b"i" * 12).decode("ascii"),
        "ciphertext": base64.b64encode(b"encrypted-wallet-secret-and-tag").decode("ascii"),
    }
    return {**record, **overrides}


@override_settings(FEATURE_FLAGS={"wallet_send": True})
class WalletBackupTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(phone_number="+66839931101", password="SafePass123!")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_requires_authentication(self):
        client = APIClient()
        self.assertEqual(client.get("/api/wallet/backup/").status_code, 401)
        self.assertEqual(client.put("/api/wallet/backup/", encrypted_record(), format="json").status_code, 401)

    def test_phone_account_cannot_read_or_write_google_backup(self):
        response = self.client.get("/api/wallet/backup/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"available": False, "reason": "google_required"})
        self.assertEqual(response["Cache-Control"], "no-store")

        response = self.client.put("/api/wallet/backup/", encrypted_record(), format="json")
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.data["code"], "google_account_required")
        self.assertFalse(WalletBackup.objects.exists())

    def test_google_account_saves_and_reads_only_its_encrypted_backup(self):
        self.user.google_sub = "google-sub-1"
        self.user.save(update_fields=["google_sub"])
        record = encrypted_record()

        response = self.client.put("/api/wallet/backup/", record, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"saved": True, "address": ADDRESS})
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(WalletBackup.objects.get(user=self.user).ciphertext, record["ciphertext"])

        response = self.client.get("/api/wallet/backup/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"available": True, "backup": record})
        self.assertEqual(response["Cache-Control"], "no-store")

        other = User.objects.create_user(phone_number="+66839931102", password="SafePass123!", google_sub="google-sub-2")
        self.client.force_authenticate(other)
        response = self.client.get("/api/wallet/backup/")
        self.assertEqual(response.data, {"available": True, "backup": None})

    def test_rejects_malformed_json_shapes_without_server_error(self):
        self.user.google_sub = "google-sub-1"
        self.user.save(update_fields=["google_sub"])
        response = self.client.put("/api/wallet/backup/", ["not", "an", "object"], format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["code"], "invalid_wallet_backup")

    def test_rejects_invalid_encryption_parameters(self):
        self.user.google_sub = "google-sub-1"
        self.user.save(update_fields=["google_sub"])
        for record in (
            encrypted_record(version=True),
            encrypted_record(iterations=599_999),
            encrypted_record(salt="not base64!"),
            encrypted_record(iv=base64.b64encode(b"short").decode("ascii")),
            encrypted_record(ciphertext=base64.b64encode(b"tiny").decode("ascii")),
        ):
            with self.subTest(record=record):
                response = self.client.put("/api/wallet/backup/", record, format="json")
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data["code"], "invalid_wallet_backup")
        self.assertFalse(WalletBackup.objects.exists())

    def test_linked_account_cannot_backup_a_different_address(self):
        self.user.google_sub = "google-sub-1"
        self.user.save(update_fields=["google_sub"])
        WalletLink.objects.create(user=self.user, address=ADDRESS)
        response = self.client.put("/api/wallet/backup/", encrypted_record(OTHER_ADDRESS), format="json")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "wallet_address_mismatch")
        self.assertFalse(WalletBackup.objects.exists())
