from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from apps.accounts.models import User
from apps.chat.choices import MessageType, RoomType
from apps.chat.models import (
    ChatRoom,
    CommunityJoinRequest,
    Message,
    OpenCommunity,
    OpenCommunityBan,
    OpenCommunityReport,
    Participant,
)


class OpenCommunityModerationTests(APITestCase):
    def setUp(self):
        self.owner = User.objects.create_user(phone_number="+66810000001", password="StrongPass123!")
        self.member = User.objects.create_user(phone_number="+66810000002", password="StrongPass123!")
        self.other_member = User.objects.create_user(phone_number="+66810000003", password="StrongPass123!")
        self.room = ChatRoom.objects.create(room_type=RoomType.GROUP, name="Test community", created_by=self.owner)
        Participant.objects.create(room=self.room, user=self.owner, is_admin=True)
        Participant.objects.create(room=self.room, user=self.member, community_display_name="Member")
        Participant.objects.create(room=self.room, user=self.other_member, community_display_name="Other member")
        self.community = OpenCommunity.objects.create(
            room=self.room,
            owner=self.owner,
            state=OpenCommunity.State.PUBLISHED,
            join_mode=OpenCommunity.JoinMode.OPEN,
        )
        self.members_url = reverse("chat:openchat-community-members", kwargs={"pk": self.community.pk})
        self.report_url = reverse("chat:openchat-community-report", kwargs={"pk": self.community.pk})
        self.join_url = reverse("chat:openchat-community-join", kwargs={"pk": self.community.pk})

    def test_owner_ban_removes_member_and_prevents_rejoining(self):
        self.client.force_authenticate(self.owner)
        response = self.client.post(self.members_url, {"user_id": self.member.pk, "action": "BAN", "reason": "spam"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(Participant.objects.filter(room=self.room, user=self.member).exists())
        self.assertTrue(OpenCommunityBan.objects.filter(community=self.community, user=self.member, banned_by=self.owner).exists())

        self.client.force_authenticate(self.member)
        response = self.client.post(self.join_url, {}, format="json")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(self.owner)
        response = self.client.get(self.members_url)
        banned = next(row for row in response.data if row["user_id"] == self.member.pk)
        self.assertTrue(banned["is_banned"])
        self.assertEqual(banned["display_name"], "Member")

    def test_non_admin_cannot_read_or_change_member_list(self):
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get(self.members_url).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            self.client.post(self.members_url, {"user_id": self.other_member.pk, "action": "BAN"}, format="json").status_code,
            status.HTTP_403_FORBIDDEN,
        )

    def test_member_can_report_another_members_message_and_only_admins_can_review(self):
        message = Message.objects.create(room=self.room, sender=self.other_member, content="Reported content", message_type=MessageType.TEXT)
        self.client.force_authenticate(self.member)
        response = self.client.post(self.report_url, {"target_message_id": message.pk, "reason": "SPAM"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        report = OpenCommunityReport.objects.get(community=self.community, reporter=self.member, target_message=message)

        self.assertEqual(self.client.get(self.report_url).status_code, status.HTTP_403_FORBIDDEN)
        self.client.force_authenticate(self.owner)
        response = self.client.get(self.report_url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data[0]["target_message_content"], "Reported content")
        response = self.client.patch(self.report_url, {"report_id": report.pk, "decision": "ACTIONED"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        report.refresh_from_db()
        self.assertEqual(report.state, OpenCommunityReport.State.ACTIONED)
        self.assertEqual(report.reviewed_by, self.owner)

    def test_join_approval_question_requires_an_answer(self):
        approval_community = OpenCommunity.objects.create(
            room=ChatRoom.objects.create(room_type=RoomType.GROUP, name="Approval community", created_by=self.owner),
            owner=self.owner,
            state=OpenCommunity.State.PUBLISHED,
            join_mode=OpenCommunity.JoinMode.APPROVAL,
            join_question="Why would you like to join?",
        )
        approval_url = reverse("chat:openchat-community-join", kwargs={"pk": approval_community.pk})
        self.client.force_authenticate(self.other_member)

        missing_answer = self.client.post(approval_url, {"display_name": "Visitor"}, format="json")
        self.assertEqual(missing_answer.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(CommunityJoinRequest.objects.filter(community=approval_community, user=self.other_member).exists())

        accepted = self.client.post(approval_url, {"display_name": "Visitor", "answer": "I want to learn."}, format="json")
        self.assertEqual(accepted.status_code, status.HTTP_202_ACCEPTED)
        join_request = CommunityJoinRequest.objects.get(community=approval_community, user=self.other_member)
        self.assertEqual(join_request.answer, "I want to learn.")
