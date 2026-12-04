import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { ShoppingBag, WalletCards } from "lucide-react";
import { useMediaQuery } from "../../hooks";
import { realtime } from "../../services/realtime";
import { socialApi } from "../../api/endpoints";
import { setTitleBadge } from "../../services/notify";
import { consumeLaunchRoom } from "../../services/pwa";
import { loadMessages, loadStatus, markRoomRead, setActiveRoom } from "../../store/actions";
import { dispatch, getState, useStore } from "../../store/store";
import NavRail from "../navigation/NavRail";
import { CallProvider } from "../calls/CallManager";
import { AppContext } from "./AppContext";
import IntroPane from "./IntroPane";
import ProfileOverlays from "../status/ProfileOverlays";
import ShareReceiver from "../common/ShareReceiver";
import { Spinner } from "../common/ui";

// Load feature panels only when their section is opened. This keeps Today,
// Home, and login-to-app startup from downloading every chat surface at once.
const ChatListPanel = lazy(() => import("../chat-list/ChatListPanel"));
const OpenChatPanel = lazy(() => import("../chat-list/OpenChatPanel"));
const HomePanel = lazy(() => import("./HomePanel"));
const MobileChatsPanel = lazy(() => import("./MobileChatsPanel"));
const ArchivedPanel = lazy(() => import("../chat-list/ArchivedPanel"));
const NewChatPanel = lazy(() => import("../chat-list/NewChatPanel"));
const NewContactPanel = lazy(() => import("../chat-list/NewContactPanel"));
const NewGroupPanel = lazy(() => import("../chat-list/NewGroupPanel"));
const OpenCommunityCreatePanel = lazy(() => import("../chat-list/OpenCommunityCreatePanel"));
const Conversation = lazy(() => import("../conversation/Conversation"));
const SearchMessages = lazy(() => import("../info/SearchMessages"));
const StatusPanel = lazy(() => import("../status/StatusPanel"));
const StatusMain = lazy(() => import("../status/StatusMain"));
const TodayNewsPanel = lazy(() => import("./TodayNewsPanel"));
const AssistantPanel = lazy(() => import("../assistant/AssistantPanel"));
const AssistantChat = lazy(() => import("../assistant/AssistantChat"));
const AllMediaDialog = lazy(() => import("../media/AllMediaDialog"));
const ContactsPanel = lazy(() => import("../contacts/ContactsPanel"));
const ProfilePanel = lazy(() => import("../profile/ProfilePanel"));
const SettingsPanel = lazy(() => import("../profile/SettingsPanel"));
const ContactInfo = lazy(() => import("../info/ContactInfo"));
const GroupInfo = lazy(() => import("../info/GroupInfo"));
const MessageInfo = lazy(() => import("../info/MessageInfo"));
const SharedMedia = lazy(() => import("../info/SharedMedia"));
const StarredPanel = lazy(() => import("../chat-list/StarredPanel"));
const AddFriendsPanel = lazy(() => import("../chat-list/AddFriendsPanel"));
const WalletPanel = lazy(() => import("../../features/wallet").then((module) => ({ default: module.WalletPanel })));
const MarketplacePanel = lazy(() => import("../marketplace/MarketplacePanel"));
const WALLET_UI_ENABLED = import.meta.env.VITE_FEATURE_WALLET_UI !== "false";

const fallback = <div className="panel panel--loading"><Spinner /></div>;

function MobileSectionSwitcher({ section, onChange }) {
  const options = WALLET_UI_ENABLED
    ? [
      { id: "wallet", label: "Wallet", icon: WalletCards },
      { id: "marketplace", label: "Marketplace", icon: ShoppingBag },
    ]
    : [{ id: "marketplace", label: "Marketplace", icon: ShoppingBag }];

  return (
    <nav className="mobile-section-switcher mobile-section-switcher--commerce" aria-label="Wallet and marketplace" role="tablist">
      {options.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" role="tab" aria-selected={section === id} className={section === id ? "is-active" : ""} onClick={() => onChange(id)}>
          <Icon size={17} strokeWidth={1.9} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

const PANELS = {
  archived: ArchivedPanel,
  newChat: NewChatPanel,
  newContact: NewContactPanel,
  addFriends: AddFriendsPanel,
  newGroup: NewGroupPanel,
  newOpenCommunity: OpenCommunityCreatePanel,
  starred: StarredPanel,
};

const SECTION_PANELS = {
  home: HomePanel,
  chats: MobileChatsPanel,
  openChat: OpenChatPanel,
  today: TodayNewsPanel,
  status: StatusPanel,
  contacts: ContactsPanel,
  profile: ProfilePanel,
  settings: SettingsPanel,
  ai: AssistantPanel,
  aiChat: ChatListPanel, // SatoshiCore AI opened from the chat list
  marketplace: MarketplacePanel,
};

const DRAWERS = {
  contact: ContactInfo,
  group: GroupInfo,
  messageInfo: MessageInfo,
  search: SearchMessages,
  media: SharedMedia,
};

function initialSectionFromLocation() {
  try {
    const params = new URLSearchParams(window.location.search);
    const legacySection = params.get("legacy_section");
    const legacySections = {
      home: "home",
      chats: "chats",
      openchat: "openChat",
      today: "today",
      social: "status",
      wallet: "wallet",
      marketplace: "marketplace",
      friends: "contacts",
      "add-friends": "chats",
      ai: "ai",
    };
    if (legacySection && legacySections[legacySection]) return legacySections[legacySection];

    const pathSections = {
      "/app": "chats",
      "/legacy-archive": "chats",
      "/app/home": "home",
      "/app/openchat": "openChat",
      "/app/today": "today",
      "/app/social": "status",
      "/app/wallet": "wallet",
      "/app/marketplace": "marketplace",
      "/app/friends": "contacts",
    };
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    const routeSection = pathSections[path];
    if (routeSection) return routeSection;

    return window.sessionStorage.getItem("satoshicore:wallet-first-login") === "1"
      || window.sessionStorage.getItem("satoshicore:wallet-google-recovery") === "1" ? "wallet" : "home";
  } catch {
    return "home";
  }
}

export default function MainLayout({ onLogout }) {
  const [section, setSectionState] = useState(initialSectionFromLocation);
  const [stack, setStack] = useState([]);
  const [drawer, setDrawer] = useState(null);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [walletLaunch, setWalletLaunch] = useState(null);
  const [walletPanelMounted, setWalletPanelMounted] = useState(() => section === "wallet");
  const activeRoomId = useStore((state) => state.activeRoomId);
  const activeExists = useStore((state) => Boolean(state.activeRoomId && state.rooms[state.activeRoomId]));
  const totalUnread = useStore((state) => Object.values(state.rooms).filter((room) => !room.isArchived && room.unread > 0).length);
  const compact = useMediaQuery("(max-width: 900px)");

  useEffect(() => setTitleBadge(totalUnread), [totalUnread]);

  // Update LIVE profile badges app-wide, not only when the Social feed is open.
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      socialApi.liveStreams()
        .then((streams) => { if (active) dispatch({ type: "live/hosts", ids: streams.map((item) => item.host?.id) }); })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  // Opening the panel that is already on top replaces it (no stacked copies
  // when a button is clicked several times).
  const pushPanel = useCallback(
    (name, props = {}) =>
      setStack((current) => {
        const top = current[current.length - 1];
        return top?.name === name ? [...current.slice(0, -1), { name, props }] : [...current, { name, props }];
      }),
    [],
  );
  const popPanel = useCallback(() => setStack((current) => current.slice(0, -1)), []);
  const resetPanels = useCallback(() => setStack([]), []);
  const openDrawer = useCallback((type, payload = {}) => setDrawer({ type, payload }), []);
  const closeDrawer = useCallback(() => setDrawer(null), []);

  const setSection = useCallback((next) => {
    if (next === "wallet" && !WALLET_UI_ENABLED) return;
    const routeSection = {
      home: "home",
      chats: "chats",
      openChat: "openchat",
      today: "today",
      status: "social",
      wallet: "wallet",
      marketplace: "marketplace",
      contacts: "friends",
      ai: "ai",
    }[next];
    if (routeSection) {
      const url = new URL(window.location.href);
      url.pathname = "/legacy-archive";
      url.searchParams.delete("from");
      url.searchParams.set("legacy_section", routeSection);
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    if (next === "wallet") {
      setWalletLaunch(null);
      setWalletPanelMounted(true);
    } else if (next === "marketplace") {
      setWalletLaunch(null);
    } else {
      setWalletLaunch(null);
      setWalletPanelMounted(false);
    }
    setSectionState(next);
    setStack([]);
    if (next === "status") loadStatus();
  }, []);

  const openWallet = useCallback((request = null) => {
    setSection("wallet");
    setDrawer(null);
    setWalletLaunch(request ? { ...request, nonce: Date.now() } : { nonce: Date.now() });
  }, [setSection]);

  // SatoshiCore AI from the chat list: the list stays, the AI chat opens beside it.
  const openAssistant = useCallback(() => {
    setActiveRoom(null);
    realtime.openRoom(null);
    setDrawer(null);
    setStack([]);
    setSectionState("aiChat");
  }, []);

  const openRoom = useCallback(
    (roomId) => {
      if (!roomId) return;
      const state = getState();
      setActiveRoom(roomId);
      realtime.openRoom(roomId);
      if (!state.messages[roomId]?.loaded) loadMessages(roomId);
      markRoomRead(roomId, { immediate: true });
      setDrawer((current) => (current && current.payload?.roomId === roomId ? current : null));
      if (!["chats"].includes(section)) setSectionState("chats");
      setStack((current) => current.filter((panel) => panel.name === "archived"));
    },
    [section],
  );

  const closeRoom = useCallback(() => {
    setActiveRoom(null);
    realtime.openRoom(null);
    setDrawer(null);
  }, []);

  // "What's new" on the update toast → Settings → App update.
  useEffect(() => {
    const handler = () => setSection("settings");
    window.addEventListener("mhtalk:open-update", handler);
    return () => window.removeEventListener("mhtalk:open-update", handler);
  }, [setSection]);

  // Desktop notifications deep-link into a chat.
  useEffect(() => {
    const handler = (event) => openRoom(Number(event.detail));
    window.addEventListener("mhtalk:open-room", handler);
    return () => window.removeEventListener("mhtalk:open-room", handler);
  }, [openRoom]);

  useEffect(() => {
    const handler = (event) => {
      const detail = event.detail || {};
      if (!Number(detail.status_id)) return;
      window.__mhtalkPendingStatus = { author_id: Number(detail.author_id), status_id: Number(detail.status_id) };
      setSection("status");
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("mhtalk:focus-status", { detail })), 350);
    };
    window.addEventListener("mhtalk:open-status", handler);
    return () => window.removeEventListener("mhtalk:open-status", handler);
  }, [setSection]);

  useEffect(() => {
    const handler = (event) => {
      const liveId = Number(event.detail?.live_id ?? event.detail);
      if (!liveId) return;
      window.__mhtalkPendingLiveId = liveId;
      setSection("status");
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("mhtalk:focus-live", { detail: liveId })), 350);
    };
    window.addEventListener("mhtalk:open-live", handler);
    return () => window.removeEventListener("mhtalk:open-live", handler);
  }, [setSection]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const statusId = Number(params.get("status"));
    if (!statusId) return;
    const authorId = Number(params.get("author")) || undefined;
    params.delete("status");
    params.delete("author");
    const search = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("mhtalk:open-status", { detail: { status_id: statusId, author_id: authorId } })), 0);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const liveId = Number(params.get("live"));
    if (!liveId) return;
    params.delete("live");
    const search = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("mhtalk:open-live", { detail: liveId })), 0);
  }, []);

  // Opened from a push notification (/?room=12): jump straight into that chat.
  useEffect(() => {
    const roomId = consumeLaunchRoom();
    // Deferred so the listener above is attached (and survives StrictMode re-runs).
    if (roomId) window.setTimeout(() => window.dispatchEvent(new CustomEvent("mhtalk:open-room", { detail: roomId })), 0);
  }, []);

  // Mark the open chat read again when the tab becomes visible.
  useEffect(() => {
    const onVisible = () => {
      const roomId = getState().activeRoomId;
      if (document.visibilityState === "visible" && roomId && getState().rooms[roomId]?.unread) markRoomRead(roomId);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Ctrl+Alt+N new chat, Escape closes the drawer / chat.
  useEffect(() => {
    const onKey = (event) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        setSectionState("chats");
        setStack([{ name: "newChat", props: {} }]);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const openMedia = useCallback(() => setMediaOpen(true), []);

  const app = useMemo(
    () => ({ openRoom, closeRoom, openAssistant, openWallet, setSection, pushPanel, popPanel, resetPanels, openDrawer, closeDrawer, openMedia, onLogout, section, compact }),
    [openRoom, closeRoom, openAssistant, openWallet, setSection, pushPanel, popPanel, resetPanels, openDrawer, closeDrawer, openMedia, onLogout, section, compact],
  );

  const showWallet = section === "wallet";
  const showMarketplace = section === "marketplace";
  const retainWalletPanel = WALLET_UI_ENABLED && (showWallet || (walletPanelMounted && showMarketplace));
  const SectionPanel = SECTION_PANELS[section] || ChatListPanel;
  const top = stack[stack.length - 1];
  const OverlayPanel = top ? PANELS[top.name] : null;
  const Drawer = drawer ? DRAWERS[drawer.type] : null;

  const showChat = section === "chats" && activeRoomId && activeExists;
  let main;
  if (showWallet || showMarketplace) main = (
    <>
      {retainWalletPanel ? <div className="wallet-panel-mount" hidden={!showWallet} aria-hidden={!showWallet}><WalletPanel launch={showWallet ? walletLaunch : null} /></div> : null}
      {showMarketplace ? <MarketplacePanel /> : null}
    </>
  );
  else if (section === "status") main = compact ? null : (
    <div className="status-desktop-layout">
      <StatusPanel />
      <StatusMain />
    </div>
  );
  else if (section === "today") main = <TodayNewsPanel />;
  else if (section === "ai" || section === "aiChat") main = <AssistantChat />;
  else if (showChat) main = <Conversation key={activeRoomId} roomId={activeRoomId} />;
  else
    main = (
      <IntroPane
        onNewChat={() => { setSectionState("chats"); setStack([{ name: "newChat", props: {} }]); }}
        onNewContact={() => { setSectionState("chats"); setStack([{ name: "addFriends", props: {} }]); }}
        onAssistant={openAssistant}
      />
    );

  // Phones show one pane: a panel opened from inside a chat (e.g. "Add to
  // contacts") brings the side pane forward; closing it returns to the chat.
  const panelOnTop = Boolean(top && top.name !== "archived");
  const mobileShowsMain = compact && (showChat || section === "ai" || section === "aiChat") && !panelOnTop;
  const mobileShowsToday = compact && section === "today" && !panelOnTop;

  return (
    <AppContext.Provider value={app}>
      <CallProvider>
        <div className={`app ${drawer ? "has-drawer" : ""} ${mobileShowsMain ? "is-mobile-main" : ""} ${mobileShowsToday ? "is-mobile-today" : ""} ${showWallet ? "is-wallet-view" : ""} ${showMarketplace ? "is-marketplace-view" : ""}`}>
          <NavRail section={section === "aiChat" ? "chats" : section} onChange={setSection} onOpenMedia={openMedia} />
          {!showWallet && !showMarketplace && section !== "today" && !(section === "status" && !compact) ? (
            <aside className="sidebar">
              <div className="sidebar__stack">
                <Suspense fallback={fallback}><SectionPanel key={section === "aiChat" ? "chats" : section} {...(section === "chats" ? { FriendsPanel: ContactsPanel } : {})} {...(section === "contacts" ? { onBack: () => setSection("home") } : {})} /></Suspense>
                {OverlayPanel ? (
                  <div className="sidebar__overlay" key={`${top.name}-${stack.length}`}>
                    <Suspense fallback={fallback}><OverlayPanel {...top.props} /></Suspense>
                  </div>
                ) : null}
              </div>
            </aside>
          ) : null}
          <main className={`main ${showWallet ? "main--wallet" : ""} ${section === "status" && !compact ? "main--status" : ""}`}>
            {compact && (showWallet || showMarketplace) ? <MobileSectionSwitcher section={showMarketplace ? "marketplace" : "wallet"} onChange={setSection} /> : null}
            <Suspense fallback={fallback}>{main}</Suspense>
          </main>
          {Drawer && showChat ? (
            <aside className="drawer" key={drawer.type}>
              <Suspense fallback={fallback}><Drawer {...drawer.payload} /></Suspense>
            </aside>
          ) : null}
        </div>
        {mediaOpen ? (
          <Suspense fallback={null}>
            <AllMediaDialog onClose={() => setMediaOpen(false)} onOpenRoom={openRoom} />
          </Suspense>
        ) : null}
        <ProfileOverlays />
        <ShareReceiver />
      </CallProvider>
    </AppContext.Provider>
  );
}
