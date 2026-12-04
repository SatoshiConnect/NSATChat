"""Discovery and membership APIs for explicitly published OpenChat communities."""

from django.contrib.auth.hashers import check_password, make_password
from django.db import transaction
from django.db.models import Count, Exists, OuterRef, Q, Subquery, TextField
from django.db.models.functions import Cast
from django.shortcuts import get_object_or_404
from django.utils import timezone
from PIL import Image, UnidentifiedImageError
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser

from .choices import RoomType
from .group_events import post_group_event
from .models import ChatRoom, CommunityJoinRequest, OpenCommunity, OpenCommunityBan, OpenCommunityReport, Participant, Message
from .permissions import is_group_admin
from .utils import broadcast_room_changed


def _community_data(community, user):
    room = community.room
    member_count = getattr(community, "_member_count", None)
    is_member = getattr(community, "_is_member", None)
    if member_count is None:
        member_count = Participant.objects.filter(room=room).count()
    if is_member is None:
        is_member = Participant.objects.filter(room=room, user=user).exists()
    is_admin = getattr(community, "_is_admin", None)
    if is_admin is None:
        is_admin = is_group_admin(user, room)
    return {
        "id": community.pk,
        "room_id": room.pk,
        "name": room.name,
        "description": room.description,
        "photo": room.photo.url if room.photo else None,
        "category": community.category,
        "category_label": community.get_category_display(),
        "tags": community.tags,
        "guidelines": community.guidelines,
        "join_question": community.join_question,
        "join_mode": community.join_mode,
        "state": community.state,
        "searchable": community.searchable,
        "preview_enabled": community.preview_enabled,
        "member_count": member_count,
        "is_member": is_member,
        "is_owner": community.owner_id == user.pk,
        "is_admin": is_admin,
        "role": "OWNER" if community.owner_id == user.pk else "ADMIN" if is_admin else "MEMBER" if is_member else "VISITOR",
        "has_pending_request": getattr(community, "_has_pending_request", False),
        "pending_request_id": getattr(community, "_pending_request_id", None),
        "created_at": community.created_at,
        "published_at": community.published_at,
    }


def _display_name(user, proposed):
    name = str(proposed or "").strip()
    if not name or name == user.phone_number or name == user.email:
        name = "Member"
    return name[:50]


def _parse_bool(value, default=True):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return str(value).strip().lower() not in ("false", "0", "no", "off", "")


def _valid_photo(photo):
    if not photo:
        return True
    if photo.size > 5 * 1024 * 1024:
        return False
    try:
        image = Image.open(photo)
        if (
            image.format not in {"JPEG", "PNG", "WEBP"}
            or image.width > 8192
            or image.height > 8192
            or image.width * image.height > 25_000_000
        ):
            return False
        image.verify()
        return True
    except (UnidentifiedImageError, OSError, ValueError):
        return False
    finally:
        photo.seek(0)


class OpenCommunityCatalogAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_read"

    def get(self, request):
        query = str(request.query_params.get("q") or "").strip()[:80]
        category = str(request.query_params.get("category") or "").strip().upper()
        mine = request.query_params.get("mine") == "1"
        if mine:
            communities = OpenCommunity.objects.filter(
                Q(room__participants__user=request.user)
                | Q(owner=request.user)
                | Q(join_requests__user=request.user, join_requests__state=CommunityJoinRequest.State.PENDING)
            ).select_related("room", "owner").distinct()
        else:
            communities = OpenCommunity.objects.filter(
                state=OpenCommunity.State.PUBLISHED,
                searchable=True,
                room__is_active=True,
            ).select_related("room", "owner")
        if category in dict(OpenCommunity.CATEGORY_CHOICES):
            communities = communities.filter(category=category)
        if query:
            communities = communities.annotate(_searchable_tags=Cast("tags", output_field=TextField())).filter(
                Q(room__name__icontains=query)
                | Q(room__description__icontains=query)
                | Q(_searchable_tags__icontains=query)
            )
        try:
            limit = min(max(int(request.query_params.get("limit", 20)), 1), 30)
            offset = max(int(request.query_params.get("offset", 0)), 0)
        except (TypeError, ValueError):
            return Response({"detail": "Invalid pagination."}, status=status.HTTP_400_BAD_REQUEST)
        total = communities.count()
        page = communities.annotate(
            _member_count=Count("room__participants", distinct=True),
            _is_member=Exists(Participant.objects.filter(room_id=OuterRef("room_id"), user=request.user)),
            _is_admin=Exists(Participant.objects.filter(room_id=OuterRef("room_id"), user=request.user, is_admin=True)),
            _has_pending_request=Exists(CommunityJoinRequest.objects.filter(community_id=OuterRef("pk"), user=request.user, state=CommunityJoinRequest.State.PENDING)),
            _pending_request_id=Subquery(CommunityJoinRequest.objects.filter(community_id=OuterRef("pk"), user=request.user, state=CommunityJoinRequest.State.PENDING).values("id")[:1]),
        ).order_by("-published_at", "-id")[offset:offset + limit]
        return Response({
            "count": total,
            "next_offset": offset + limit if offset + limit < total else None,
            "results": [_community_data(community, request.user) for community in page],
        })


class OpenCommunityCreateAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser, FormParser, MultiPartParser)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_create"

    def post(self, request):
        name = str(request.data.get("name") or "").strip()
        description = str(request.data.get("description") or "").strip()
        category = str(request.data.get("category") or "OTHER").strip().upper()
        join_mode = str(request.data.get("join_mode") or "OPEN").strip().upper()
        guidelines = str(request.data.get("guidelines") or "").strip()
        join_question = str(request.data.get("join_question") or "").strip()
        display_name = _display_name(request.user, request.data.get("display_name"))
        if not name or len(name) > 80:
            return Response({"name": ["Enter a community name (80 characters or fewer)."]}, status=status.HTTP_400_BAD_REQUEST)
        if not description or len(description) > 255:
            return Response({"description": ["Enter a short description (255 characters or fewer)."]}, status=status.HTTP_400_BAD_REQUEST)
        if category not in dict(OpenCommunity.CATEGORY_CHOICES):
            return Response({"category": ["Choose a valid category."]}, status=status.HTTP_400_BAD_REQUEST)
        if join_mode not in OpenCommunity.JoinMode.values:
            return Response({"join_mode": ["Choose open, code, or approval access."]}, status=status.HTTP_400_BAD_REQUEST)
        if len(guidelines) > 3000:
            return Response({"guidelines": ["Guidelines must be 3,000 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
        if len(join_question) > 255:
            return Response({"join_question": ["Join question must be 255 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
        join_code = str(request.data.get("join_code") or "").strip()
        if join_mode == OpenCommunity.JoinMode.CODE and not 4 <= len(join_code) <= 32:
            return Response({"join_code": ["Use a community-specific code between 4 and 32 characters."]}, status=status.HTTP_400_BAD_REQUEST)
        raw_tags = request.data.get("tags") or []
        if isinstance(raw_tags, str):
            raw_tags = raw_tags.split(",")
        if not isinstance(raw_tags, (list, tuple)):
            return Response({"tags": ["Tags must be a list of text values."]}, status=status.HTTP_400_BAD_REQUEST)
        tags = list(dict.fromkeys(str(tag).strip().lstrip("#")[:24] for tag in raw_tags if str(tag).strip()))[:10]
        photo = request.FILES.get("photo")
        if photo and not _valid_photo(photo):
            return Response({"photo": ["Upload a valid JPEG, PNG, or WebP image of 5 MB or less."]}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            room = ChatRoom.objects.create(
                name=name,
                description=description,
                photo=photo,
                room_type=RoomType.GROUP,
                created_by=request.user,
            )
            Participant.objects.create(room=room, user=request.user, is_admin=True, community_display_name=display_name)
            community = OpenCommunity.objects.create(
                room=room,
                owner=request.user,
                category=category,
                join_mode=join_mode,
                searchable=_parse_bool(request.data.get("searchable")),
                preview_enabled=_parse_bool(request.data.get("preview_enabled")),
                guidelines=guidelines,
                join_question=join_question if join_mode == OpenCommunity.JoinMode.APPROVAL else "",
                tags=tags,
                join_code_hash=make_password(join_code) if join_mode == OpenCommunity.JoinMode.CODE else "",
            )
        broadcast_room_changed(room.pk, "created")
        return Response(_community_data(community, request.user), status=status.HTTP_201_CREATED)


class OpenCommunityUpdateAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser, FormParser, MultiPartParser)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_create"

    def patch(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room"), pk=pk)
        if community.owner_id != request.user.pk:
            return Response({"detail": "Only the community owner can edit its public settings."}, status=status.HTTP_403_FORBIDDEN)
        room = community.room
        room_fields = {}
        community_fields = {}
        if "name" in request.data:
            name = str(request.data.get("name") or "").strip()
            if not name or len(name) > 80:
                return Response({"name": ["Enter a community name (80 characters or fewer)."]}, status=status.HTTP_400_BAD_REQUEST)
            room_fields["name"] = name
        if "description" in request.data:
            description = str(request.data.get("description") or "").strip()
            if len(description) > 255:
                return Response({"description": ["Description must be 255 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
            room_fields["description"] = description
        if "photo" in request.FILES:
            photo = request.FILES["photo"]
            if not _valid_photo(photo):
                return Response({"photo": ["Upload a valid JPEG, PNG, or WebP image of 5 MB or less."]}, status=status.HTTP_400_BAD_REQUEST)
            room_fields["photo"] = photo
        if "category" in request.data:
            category = str(request.data.get("category") or "").strip().upper()
            if category not in dict(OpenCommunity.CATEGORY_CHOICES):
                return Response({"category": ["Choose a valid category."]}, status=status.HTTP_400_BAD_REQUEST)
            community_fields["category"] = category
        if "guidelines" in request.data:
            guidelines = str(request.data.get("guidelines") or "").strip()
            if len(guidelines) > 3000:
                return Response({"guidelines": ["Guidelines must be 3,000 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
            community_fields["guidelines"] = guidelines
        if "join_question" in request.data:
            question = str(request.data.get("join_question") or "").strip()
            if len(question) > 255:
                return Response({"join_question": ["Join question must be 255 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
            community_fields["join_question"] = question
        if "tags" in request.data:
            raw_tags = request.data.get("tags") or []
            if isinstance(raw_tags, str):
                raw_tags = raw_tags.split(",")
            if not isinstance(raw_tags, (list, tuple)):
                return Response({"tags": ["Tags must be a list of text values."]}, status=status.HTTP_400_BAD_REQUEST)
            community_fields["tags"] = list(dict.fromkeys(str(tag).strip().lstrip("#")[:24] for tag in raw_tags if str(tag).strip()))[:10]
        if "searchable" in request.data:
            community_fields["searchable"] = _parse_bool(request.data.get("searchable"))
        if "preview_enabled" in request.data:
            community_fields["preview_enabled"] = _parse_bool(request.data.get("preview_enabled"))
        if "join_mode" in request.data:
            join_mode = str(request.data.get("join_mode") or "").strip().upper()
            if join_mode not in OpenCommunity.JoinMode.values:
                return Response({"join_mode": ["Choose open, code, or approval access."]}, status=status.HTTP_400_BAD_REQUEST)
            join_code = str(request.data.get("join_code") or "").strip()
            if join_mode == OpenCommunity.JoinMode.CODE and join_code and not 4 <= len(join_code) <= 32:
                return Response({"join_code": ["Use a community-specific code between 4 and 32 characters."]}, status=status.HTTP_400_BAD_REQUEST)
            if join_mode == OpenCommunity.JoinMode.CODE and not join_code and community.join_mode != OpenCommunity.JoinMode.CODE:
                return Response({"join_code": ["Set a community access code before enabling code access."]}, status=status.HTTP_400_BAD_REQUEST)
            community_fields["join_mode"] = join_mode
            if join_mode == OpenCommunity.JoinMode.CODE and join_code:
                community_fields["join_code_hash"] = make_password(join_code)
            elif join_mode != OpenCommunity.JoinMode.CODE:
                community_fields["join_code_hash"] = ""
            if join_mode != OpenCommunity.JoinMode.APPROVAL:
                community_fields["join_question"] = ""
        if not room_fields and not community_fields:
            return Response({"detail": "No editable community settings were provided."}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            for field, value in room_fields.items():
                setattr(room, field, value)
            if room_fields:
                room.save(update_fields=tuple(room_fields) + ("updated_at",))
            for field, value in community_fields.items():
                setattr(community, field, value)
            if community.state == OpenCommunity.State.PUBLISHED:
                community.state = OpenCommunity.State.PENDING
                community.published_at = None
            community.save(update_fields=tuple(community_fields) + ("state", "published_at", "updated_at"))
        broadcast_room_changed(room.pk, "updated")
        return Response(_community_data(community, request.user))


class OpenCommunityDetailAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_read"

    def get(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room", "owner"), pk=pk)
        if community.state != OpenCommunity.State.PUBLISHED and community.owner_id != request.user.pk and not is_group_admin(request.user, community.room):
            return Response({"detail": "Community not found."}, status=status.HTTP_404_NOT_FOUND)
        data = _community_data(community, request.user)
        if not community.preview_enabled and not data["is_member"] and not data["is_owner"]:
            data["description"] = ""
            data["guidelines"] = ""
            data["tags"] = []
        return Response(data)


class OpenCommunityJoinAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_join"

    def post(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room", "owner"), pk=pk, state=OpenCommunity.State.PUBLISHED, room__is_active=True)
        if Participant.objects.filter(room=community.room, user=request.user).exists():
            return Response({"state": "JOINED", "room_id": community.room_id})
        if OpenCommunityBan.objects.filter(community=community, user=request.user).exists():
            return Response({"detail": "You can't join this community."}, status=status.HTTP_403_FORBIDDEN)
        display_name = _display_name(request.user, request.data.get("display_name"))
        if community.join_mode == OpenCommunity.JoinMode.CODE:
            code = str(request.data.get("join_code") or "").strip()
            if not code or not check_password(code, community.join_code_hash):
                return Response({"detail": "That community code is not valid."}, status=status.HTTP_400_BAD_REQUEST)
        if community.join_mode == OpenCommunity.JoinMode.APPROVAL:
            answer = str(request.data.get("answer") or "").strip()
            if len(answer) > 500:
                return Response({"answer": ["Answer must be 500 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
            if community.join_question and not answer:
                return Response({"answer": ["Please answer the community's join question."]}, status=status.HTTP_400_BAD_REQUEST)
            join_request, _ = CommunityJoinRequest.objects.update_or_create(
                community=community,
                user=request.user,
                defaults={"display_name": display_name, "answer": answer, "state": CommunityJoinRequest.State.PENDING, "reviewed_by": None, "reviewed_at": None},
            )
            return Response({"state": "PENDING", "request_id": join_request.pk}, status=status.HTTP_202_ACCEPTED)
        with transaction.atomic():
            Participant.objects.get_or_create(room=community.room, user=request.user, defaults={"community_display_name": display_name})
        post_group_event(community.room, request.user, "joined_community", "{actor} joined the community", request=request)
        broadcast_room_changed(community.room_id, "participant_added")
        return Response({"state": "JOINED", "room_id": community.room_id})


class OpenCommunityJoinRequestsAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_read"

    def get(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room"), pk=pk)
        if not is_group_admin(request.user, community.room):
            return Response({"detail": "Only community admins can review join requests."}, status=status.HTTP_403_FORBIDDEN)
        requests = community.join_requests.filter(state=CommunityJoinRequest.State.PENDING).select_related("user")[:100]
        return Response([{
            "id": item.pk,
            "display_name": item.display_name,
            "answer": item.answer,
            "question": community.join_question,
            "created_at": item.created_at,
        } for item in requests])

    def post(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room"), pk=pk)
        try:
            request_id = int(request.data.get("request_id"))
        except (TypeError, ValueError):
            return Response({"request_id": ["A valid request ID is required."]}, status=status.HTTP_400_BAD_REQUEST)
        decision = str(request.data.get("decision") or "").upper()
        if decision == "CANCELLED":
            join_request = get_object_or_404(
                CommunityJoinRequest,
                pk=request_id,
                community=community,
                user=request.user,
                state=CommunityJoinRequest.State.PENDING,
            )
            join_request.state = CommunityJoinRequest.State.CANCELLED
            join_request.save(update_fields=("state",))
            return Response({"state": join_request.state, "room_id": None})
        if not is_group_admin(request.user, community.room):
            return Response({"detail": "Only community admins can review join requests."}, status=status.HTTP_403_FORBIDDEN)
        if decision not in ("APPROVED", "REJECTED"):
            return Response({"decision": ["Choose APPROVED or REJECTED."]}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            join_request = get_object_or_404(
                CommunityJoinRequest.objects.select_for_update(),
                pk=request_id,
                community=community,
                state=CommunityJoinRequest.State.PENDING,
            )
            join_request.state = decision
            join_request.reviewed_by = request.user
            join_request.reviewed_at = timezone.now()
            join_request.save(update_fields=("state", "reviewed_by", "reviewed_at"))
            if decision == "APPROVED":
                Participant.objects.get_or_create(room=community.room, user=join_request.user, defaults={"community_display_name": join_request.display_name})
        if decision == "APPROVED":
            post_group_event(community.room, join_request.user, "joined_community", "{actor} joined the community", request=request)
            broadcast_room_changed(community.room_id, "participant_added")
        return Response({"state": join_request.state, "room_id": community.room_id if decision == "APPROVED" else None})


class OpenCommunityMembersAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_read"

    def _community(self, pk):
        return get_object_or_404(OpenCommunity.objects.select_related("room", "owner"), pk=pk)

    def get(self, request, pk):
        community = self._community(pk)
        if not is_group_admin(request.user, community.room):
            return Response({"detail": "Only community admins can manage members."}, status=status.HTTP_403_FORBIDDEN)
        members = Participant.objects.filter(room=community.room).select_related("user").order_by("joined_at")[:500]
        rows = [{
            "user_id": member.user_id,
            "display_name": member.community_display_name or "Member",
            "is_admin": member.is_admin,
            "is_owner": member.user_id == community.owner_id,
            "role": "OWNER" if member.user_id == community.owner_id else "ADMIN" if member.is_admin else "MEMBER",
            "is_banned": False,
            "joined_at": member.joined_at,
        } for member in members]
        if community.owner_id == request.user.pk:
            active_ids = {row["user_id"] for row in rows}
            rows.extend({
                "user_id": ban.user_id,
                "display_name": ban.display_name or "Member",
                "is_admin": False,
                "is_owner": False,
                "role": "BANNED",
                "is_banned": True,
                "joined_at": None,
            } for ban in community.bans.exclude(user_id__in=active_ids).order_by("created_at")[:100])
        return Response(rows)

    def post(self, request, pk):
        community = self._community(pk)
        if not is_group_admin(request.user, community.room):
            return Response({"detail": "Only community admins can manage members."}, status=status.HTTP_403_FORBIDDEN)
        try:
            target_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            return Response({"user_id": ["A valid member ID is required."]}, status=status.HTTP_400_BAD_REQUEST)
        action = str(request.data.get("action") or "REMOVE").upper()
        if action not in ("REMOVE", "BAN", "UNBAN", "MAKE_ADMIN", "REMOVE_ADMIN"):
            return Response({"action": ["Choose REMOVE, BAN, UNBAN, MAKE_ADMIN, or REMOVE_ADMIN."]}, status=status.HTTP_400_BAD_REQUEST)
        if target_id == community.owner_id or target_id == request.user.pk:
            return Response({"detail": "The owner cannot remove or ban themselves or another owner."}, status=status.HTTP_400_BAD_REQUEST)
        if action == "UNBAN":
            if request.user.pk != community.owner_id:
                return Response({"detail": "Only the owner can lift a community ban."}, status=status.HTTP_403_FORBIDDEN)
            OpenCommunityBan.objects.filter(community=community, user_id=target_id).delete()
            return Response({"action": "UNBAN", "user_id": target_id})
        target = get_object_or_404(Participant.objects.select_related("user"), room=community.room, user_id=target_id)
        if target.is_admin and request.user.pk != community.owner_id:
            return Response({"detail": "Only the owner can manage another admin."}, status=status.HTTP_403_FORBIDDEN)
        if action in ("MAKE_ADMIN", "REMOVE_ADMIN"):
            if request.user.pk != community.owner_id:
                return Response({"detail": "Only the community owner can change admin roles."}, status=status.HTTP_403_FORBIDDEN)
            target.is_admin = action == "MAKE_ADMIN"
            target.save(update_fields=("is_admin",))
            broadcast_room_changed(community.room_id, "updated")
            return Response({"action": action, "user_id": target_id, "is_admin": target.is_admin})
        if action == "BAN":
            reason = str(request.data.get("reason") or "").strip()[:500]
            OpenCommunityBan.objects.get_or_create(community=community, user_id=target_id, defaults={"banned_by": request.user, "reason": reason, "display_name": target.community_display_name or "Member"})
            community.join_requests.filter(user_id=target_id, state=CommunityJoinRequest.State.PENDING).update(state=CommunityJoinRequest.State.CANCELLED)
        target.delete()
        broadcast_room_changed(community.room_id, "participant_removed", extra_user_ids=[target_id])
        return Response({"action": action, "user_id": target_id})


class OpenCommunityReportAPIView(APIView):
    permission_classes = (IsAuthenticated,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "openchat_report"

    def get(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room"), pk=pk)
        if not is_group_admin(request.user, community.room):
            return Response({"detail": "Only community admins can review reports."}, status=status.HTTP_403_FORBIDDEN)
        rows = community.reports.filter(state=OpenCommunityReport.State.OPEN).select_related("reporter", "target_user", "target_message")[:100]
        return Response([{
            "id": row.pk,
            "reason": row.reason,
            "details": row.details,
            "target_user_id": row.target_user_id,
            "target_display_name": row.target_user.chat_participations.filter(room=community.room).values_list("community_display_name", flat=True).first() if row.target_user_id else None,
            "target_message_id": row.target_message_id,
            "target_message_content": row.target_message.content[:1000] if row.target_message_id and row.target_message and not row.target_message.is_deleted else None,
            "created_at": row.created_at,
        } for row in rows])

    def patch(self, request, pk):
        community = get_object_or_404(OpenCommunity.objects.select_related("room"), pk=pk)
        if not is_group_admin(request.user, community.room):
            return Response({"detail": "Only community admins can review reports."}, status=status.HTTP_403_FORBIDDEN)
        report = get_object_or_404(community.reports, pk=request.data.get("report_id"), state=OpenCommunityReport.State.OPEN)
        decision = str(request.data.get("decision") or "").upper()
        if decision not in ("ACTIONED", "DISMISSED"):
            return Response({"decision": ["Choose ACTIONED or DISMISSED."]}, status=status.HTTP_400_BAD_REQUEST)
        report.state = decision
        report.reviewed_by = request.user
        report.reviewed_at = timezone.now()
        report.save(update_fields=("state", "reviewed_by", "reviewed_at"))
        return Response({"id": report.pk, "state": report.state})

    def post(self, request, pk):
        community = get_object_or_404(OpenCommunity, pk=pk, state=OpenCommunity.State.PUBLISHED)
        if community.owner_id == request.user.pk:
            return Response({"detail": "You cannot report your own community."}, status=status.HTTP_400_BAD_REQUEST)
        reason = str(request.data.get("reason") or "OTHER").upper()
        if reason not in OpenCommunityReport.Reason.values:
            return Response({"reason": ["Choose a valid report reason."]}, status=status.HTTP_400_BAD_REQUEST)
        details = str(request.data.get("details") or "").strip()
        if len(details) > 1000:
            return Response({"details": ["Details must be 1,000 characters or fewer."]}, status=status.HTTP_400_BAD_REQUEST)
        target_user = None
        target_message = None
        if request.data.get("target_user_id"):
            target_user = get_object_or_404(Participant.objects.filter(room=community.room).exclude(user=request.user), user_id=request.data.get("target_user_id")).user
        if request.data.get("target_message_id"):
            target_message = get_object_or_404(Message, pk=request.data.get("target_message_id"), room=community.room)
            if target_message.sender_id == request.user.pk:
                return Response({"detail": "You cannot report your own message."}, status=status.HTTP_400_BAD_REQUEST)
        if target_user and target_message:
            return Response({"detail": "Choose one report target."}, status=status.HTTP_400_BAD_REQUEST)
        if (target_user or target_message) and not Participant.objects.filter(room=community.room, user=request.user).exists():
            return Response({"detail": "Join this community before reporting a member or message."}, status=status.HTTP_403_FORBIDDEN)
        defaults = {"reason": reason, "details": details}
        report, created = OpenCommunityReport.objects.get_or_create(
            community=community, reporter=request.user, target_user=target_user, target_message=target_message,
            defaults=defaults,
        )
        return Response({"reported": True, "already_reported": not created, "state": report.state}, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
