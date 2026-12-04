import base64
from urllib.parse import parse_qs, urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.wallet_integration.models import WalletLink, WalletLinkChallenge


def encode_public_address(public_key):
    body = b"\x30" + public_key
    crc = 0
    for byte in body:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    payload = body + bytes((crc & 0xFF, crc >> 8))
    return base64.b32encode(payload).decode("ascii").rstrip("=")


class WalletLinkTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(phone_number="+66839931131", password="SafePass123!")
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.private_key = Ed25519PrivateKey.generate()
        self.public_key = self.private_key.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        self.address = encode_public_address(self.public_key)

    def challenge(self):
        response = self.client.post("/api/wallet/link/start/")
        self.assertEqual(response.status_code, 201)
        fragment = parse_qs(urlparse(response.data["wallet_url"]).fragment)
        return fragment["token"][0], fragment["message"][0]

    def test_wallet_site_origin_can_submit_the_signed_one_time_link_proof(self):
        response = APIClient().options(
            "/api/wallet/link/confirm/",
            HTTP_ORIGIN="https://wallet.satoshicore.org",
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS="content-type",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Access-Control-Allow-Origin"], "https://wallet.satoshicore.org")
        self.assertIn("POST", response["Access-Control-Allow-Methods"])

    def test_signed_google_signup_wallet_is_bound_to_its_authenticated_account(self):
        token, message = self.challenge()
        signature = base64.urlsafe_b64encode(self.private_key.sign(message.encode("utf-8"))).decode("ascii").rstrip("=")

        response = APIClient().post("/api/wallet/link/confirm/", {
            "token": token,
            "address": self.address,
            "signature": signature,
        }, format="json")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {"connected": True, "address": self.address})
        self.assertEqual(WalletLink.objects.get(user=self.user).address, self.address)
        self.assertIsNotNone(WalletLinkChallenge.objects.get(user=self.user).consumed_at)
        self.assertEqual(APIClient().post("/api/wallet/link/confirm/", {
            "token": token,
            "address": self.address,
            "signature": signature,
        }, format="json").status_code, 410)

    def test_link_requires_the_private_key_proof_and_a_live_one_time_challenge(self):
        token, message = self.challenge()
        other_key = Ed25519PrivateKey.generate()
        wrong_signature = base64.urlsafe_b64encode(other_key.sign(message.encode("utf-8"))).decode("ascii").rstrip("=")
        response = APIClient().post("/api/wallet/link/confirm/", {
            "token": token,
            "address": self.address,
            "signature": wrong_signature,
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(WalletLink.objects.exists())

        WalletLinkChallenge.objects.update(expires_at="2000-01-01T00:00:00Z")
        signature = base64.urlsafe_b64encode(self.private_key.sign(message.encode("utf-8"))).decode("ascii").rstrip("=")
        response = APIClient().post("/api/wallet/link/confirm/", {
            "token": token,
            "address": self.address,
            "signature": signature,
        }, format="json")
        self.assertEqual(response.status_code, 410)
        self.assertFalse(WalletLink.objects.exists())
