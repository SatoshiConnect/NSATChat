import { useEffect, useMemo, useState } from "react";
import { useStarredCount } from "../../hooks";
import { Ban, Bell, BellOff, Eraser, Eye, EyeOff, Heart, HeartOff, Pencil, Phone, Share2, Star, Timer, Trash2, UserCheck, UserPlus, Video } from "lucide-react";
import { ForwardDialog } from "../conversation/dialogs";
import { sendContactCard } from "../conversation/shareContact";
import { errorMessage } from "../../api/client";
import { contactsApi, statusApi, socialApi } from "../../api/endpoints";
import { favoriteRoom, loadStatus, muteRoom } from "../../store/actions";
import { useStore } from "../../store/store";
import { lastSeenLabel } from "../../utils/format";
import { contactsByUser, disappearingLabel, profileName, roomTitle } from "../../utils/messages";
import { formatPhone } from "../../utils/phone";
import { Avatar, Modal, PanelHeader, Toggle } from "../common/ui";
import { useApp } from "../layout/AppContext";
import { askBlock, askClearChat, askDeleteChat, askMute } from "../chat-list/roomMenu";
import { ContactForm } from "../chat-list/NewContactPanel";
import { useCalls } from "../calls/callContext";
import { toast } from "../../services/toast";
import Lightbox from "../media/Lightbox";
import { InfoRow, MediaSummary } from "./shared";
import { DisappearingDialog } from "../conversation/FeatureDialogs";
import { ringFor, useStatusGroup } from "../status/statusRing";
import { openAvatarMenu } from "../status/profileOverlay";
import StatusViewer from "../status/StatusViewer";

/** Contact info drawer (1:1 chats). */
export default function ContactInfo({ roomId }) {
  const app = useApp();
  const { startCall } = useCalls();
  const room = useStore((state) => state.rooms[roomId]);
  const me = useStore((state) => state.me);
  const starredCount = useStarredCount(roomId);
  const contacts = useStore((state) => state.contacts);
  const presence = useStore((state) => (room?.otherUser ? state.presence[room.otherUser.id] : null));
  const realtimeConnected = useStore((state) => state.connection === "online");
  const liveNow = useStore((state) => Boolean(room?.otherUser && state.liveHosts.includes(Number(room.otherUser.id))));
  const blocked = useStore((state) => (room?.otherUser ? state.blocked.includes(Number(room.otherUser.id)) : false));
  const contactMap = useMemo(() => contactsByUser(contacts), [contacts]);
  const [groups, setGroups] = useState([]);
  const [editing, setEditing] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [viewPhoto, setViewPhoto] = useState(false);
  const [disappearingOpen, setDisappearingOpen] = useState(false);
  const [highlights, setHighlights] = useState([]);
  const [highlightViewer, setHighlightViewer] = useState(null);
  const [followState, setFollowState] = useState(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [socialMuted, setSocialMuted] = useState(false);
  const [socialMuteBusy, setSocialMuteBusy] = useState(false);

  const user = room?.otherUser;
  const saved = user ? contactMap.get(Number(user.id)) : null;
  const statusGroup = useStatusGroup(user?.id);

  useEffect(() => {
    if (!user?.id) return;
    contactsApi.commonGroups(user.id).then(setGroups).catch(() => setGroups([]));
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || blocked) return;
    let cancelled = false;
    statusApi.highlights(user.id).then((items) => { if (!cancelled) setHighlights(items); }).catch(() => { if (!cancelled) setHighlights([]); });
    return () => { cancelled = true; };
  }, [user?.id, blocked]);

  useEffect(() => {
    if (!user?.id || Number(user.id) === Number(me?.id) || blocked) return;
    let cancelled = false;
    socialApi.followStatus(user.id).then((value) => { if (!cancelled) setFollowState({ ...value, userId: Number(user.id) }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [user?.id, me?.id, blocked]);

  useEffect(() => {
    if (!user?.id || Number(user.id) === Number(me?.id) || blocked) return;
    let cancelled = false;
    socialApi.muteStatus(user.id).then((value) => { if (!cancelled) setSocialMuted(Boolean(value.muted)); }).catch(() => {});
    return () => { cancelled = true; };
  }, [user?.id, me?.id, blocked]);

  async function toggleFollow() {
    if (!user?.id || followBusy) return;
    const current = followState?.userId === Number(user.id) ? followState : null;
    setFollowBusy(true);
    try {
      if (current?.following || current?.request_pending) {
        await socialApi.unfollow(user.id);
        setFollowState({ ...current, following: false, request_pending: false });
      } else {
        setFollowState({ ...(await socialApi.follow(user.id)), userId: Number(user.id) });
      }
      await loadStatus();
    } catch (error) { toast.error(errorMessage(error, "Couldn't update follow status.")); }
    finally { setFollowBusy(false); }
  }

  async function toggleSocialMute() {
    if (!user?.id || socialMuteBusy) return;
    setSocialMuteBusy(true);
    try {
      const result = socialMuted ? await socialApi.unmuteUser(user.id) : await socialApi.muteUser(user.id);
      setSocialMuted(Boolean(result.muted));
      toast.success(result.muted ? "Posts and stories from this account are muted." : "Posts and stories from this account are visible again.");
    } catch (error) { toast.error(errorMessage(error, "Couldn't update mute setting.")); }
    finally { setSocialMuteBusy(false); }
  }

  if (!room || !user) return null;
  const title = roomTitle(room, contactMap, me);
  const about = user.profile?.about;
  const online = realtimeConnected && Boolean(presence ? presence.is_online : user.profile?.is_online);
  const lastSeen = presence?.last_seen || user.profile?.last_seen;
  const photo = user.profile?.profile_picture;

  return (
    <section className="panel info-panel">
      <PanelHeader title="Contact info" onBack={app.closeDrawer} variant="close" actions={saved ? <button type="button" className="icon-btn" aria-label="Edit contact" onClick={() => setEditing(true)}><Pencil size={19} /></button> : null} />
      <div className="panel__scroll">
        <div className="info-hero">
          <Avatar
            src={photo}
            name={title}
            size={200}
            ring={ringFor(statusGroup)}
            live={liveNow}
            online={!blocked && Boolean(online)}
            onClick={ringFor(statusGroup) ? (event) => openAvatarMenu(event.currentTarget, { userId: user.id, title, photo }) : photo ? () => setViewPhoto(true) : undefined}
          />
          <h2>{title}</h2>
          <p className="info-hero__sub">{saved ? formatPhone(user.phone_number) : profileName(user) ? `~ ${profileName(user)}` : ""}</p>
          {!blocked ? <p className="info-hero__presence">{liveNow ? "LIVE now" : online ? "online" : lastSeen ? lastSeenLabel(lastSeen) : ""}</p> : null}
          <div className="info-hero__actions">
            <button type="button" onClick={() => startCall(room, "audio")} disabled={blocked}>
              <Phone size={20} /> Voice
            </button>
            <button type="button" onClick={() => startCall(room, "video")} disabled={blocked}>
              <Video size={20} /> Video
            </button>
            {!saved ? (
              <button type="button" onClick={() => setEditing(true)}>
                <UserPlus size={20} /> Add
              </button>
            ) : null}
            {Number(user.id) !== Number(me?.id) && !blocked ? <button type="button" onClick={toggleFollow} disabled={followBusy || !followState || followState.userId !== Number(user.id)}>{followState?.following || followState?.request_pending ? <UserCheck size={20} /> : <UserPlus size={20} />}{followState?.following ? "Following" : followState?.request_pending ? "Requested" : "Follow"}</button> : null}
          </div>
        </div>

        <div className="info-section">
          <span className="info-label">About</span>
          <p className="info-value">{about || "Hey there! I'm using SatoshiCore."}</p>
          {!saved ? (
            <>
              <span className="info-label">Phone number</span>
              <p className="info-value">{formatPhone(user.phone_number)}</p>
            </>
          ) : null}
        </div>

        {!blocked && highlights.length ? <div className="info-section info-highlights"><span className="info-label">Story highlights</span><div className="info-highlights__list">{highlights.map((highlight) => { const cover = highlight.items.find((story) => story.id === highlight.cover_status_id) || highlight.items[0]; return <button key={highlight.id} type="button" className="info-highlights__item" onClick={() => setHighlightViewer({ user, statuses: highlight.items.map((story) => ({ ...story, is_viewed: true })) })}><span className="info-highlights__cover">{cover?.media ? <img src={cover.media} alt="" /> : <span>✦</span>}</span><span>{highlight.title}</span><small>{highlight.item_count}</small></button>; })}</div></div> : null}

        <MediaSummary roomId={room.id} onOpen={() => app.openDrawer("media", { roomId: room.id })} />

        <div className="info-section info-section--list">
          <InfoRow icon={Star} title="Starred messages" onClick={() => app.pushPanel("starred", { roomId: room.id })} trailing={starredCount ? <span className="info-action__count">{starredCount}</span> : null} />
          <InfoRow
            icon={Timer}
            title="Disappearing messages"
            subtitle={disappearingLabel(room.disappearingSeconds)}
            onClick={() => setDisappearingOpen(true)}
          />
          <InfoRow
            icon={room.isMuted ? BellOff : Bell}
            title="Mute notifications"
            trailing={<Toggle checked={room.isMuted} label="Mute notifications" onChange={(value) => (value ? askMute(room) : muteRoom(room.id, "off"))} />}
          />
        </div>

        {groups.length ? (
          <div className="info-section info-section--list">
            <span className="info-label info-label--pad">{groups.length} group{groups.length > 1 ? "s" : ""} in common</span>
            {groups.map((group) => (
              <button key={group.id} type="button" className="row" onClick={() => app.openRoom(group.id)}>
                <Avatar src={group.photo} name={group.name} group size={40} />
                <span className="row__body">
                  <span className="row__title">{group.name}</span>
                  <span className="row__subtitle">{group.member_names.join(", ")}</span>
                </span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="info-section info-section--list">
          {Number(user.id) !== Number(me?.id) && !blocked ? <InfoRow icon={socialMuted ? Eye : EyeOff} title={socialMuted ? "Unmute posts and stories" : "Mute posts and stories"} onClick={toggleSocialMute} disabled={socialMuteBusy} /> : null}
          <InfoRow
            icon={room.isFavorite ? HeartOff : Heart}
            title={room.isFavorite ? "Remove from favorites" : "Add to favorites"}
            onClick={() => favoriteRoom(room.id, !room.isFavorite)}
          />
          {user?.phone_number ? <InfoRow icon={Share2} title="Share contact" onClick={() => setShareOpen(true)} /> : null}
          <InfoRow icon={Ban} title={blocked ? `Unblock ${title}` : `Block ${title}`} danger onClick={() => askBlock(room, title, blocked)} />
          <InfoRow icon={Eraser} title="Clear chat" danger onClick={() => askClearChat(room)} />
          <InfoRow icon={Trash2} title="Delete chat" danger onClick={() => askDeleteChat(room, title)} />
        </div>
      </div>

      {editing ? (
        <Modal title={saved ? "Edit contact" : "Save contact"} onClose={() => setEditing(false)} width={460}>
          <ContactForm
            contact={saved}
            initialPhone={user.phone_number}
            initialName={saved ? "" : profileName(user)}
            initialUser={saved ? null : user}
            sourceRoomId={saved ? null : room.id}
            openChatOnCreate={false}
            onDone={() => setEditing(false)}
            onCancel={() => setEditing(false)}
          />
        </Modal>
      ) : null}
      {highlightViewer ? <StatusViewer groups={[highlightViewer]} onClose={() => setHighlightViewer(null)} /> : null}
      {disappearingOpen ? <DisappearingDialog room={room} onClose={() => setDisappearingOpen(false)} /> : null}
      {shareOpen ? (
        <ForwardDialog
          title={`Share ${title} to`}
          onClose={() => setShareOpen(false)}
          onSend={(roomIds) => sendContactCard({ name: title, phone: user.phone_number }, roomIds)}
        />
      ) : null}
      {viewPhoto ? (
        <Lightbox
          items={[{ message: { id: `photo-${user.id}`, sender: user, created_at: user.profile?.updated_at || new Date().toISOString(), content: "" }, attachment: { id: "p", file: photo, mime_type: "image/jpeg", file_name: "profile.jpg" } }]}
          nameOf={() => title}
          onClose={() => setViewPhoto(false)}
        />
      ) : null}
    </section>
  );
}
