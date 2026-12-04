import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Flag, LockKeyhole, MessageSquarePlus, Search, ShieldCheck, Users, UserPlus, X, Pencil, UserMinus, Ban } from "lucide-react";
import { errorMessage } from "../../api/client";
import { chatApi } from "../../api/endpoints";
import { loadRooms } from "../../store/actions";
import { toast } from "../../services/toast";
import "../../styles/openchat.css";
import { Avatar, EmptyState, IconButton, PanelHeader, SearchInput, Spinner } from "../common/ui";
import { useApp } from "../layout/AppContext";

const CATEGORIES = [
  ["", "All"], ["GENERAL", "General"], ["EDUCATION", "Education"], ["GAMING", "Gaming"],
  ["LOCAL", "Local"], ["TECH", "Technology"], ["BUSINESS", "Business"], ["ENTERTAINMENT", "Entertainment"], ["OTHER", "Other"],
];
const JOIN_LABELS = { OPEN: "Open to join", CODE: "Code required", APPROVAL: "Admin approval" };

export default function OpenChatPanel() {
  const app = useApp();
  const [tab, setTab] = useState("discover");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [communities, setCommunities] = useState([]);
  const [nextOffset, setNextOffset] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [expandedId, setExpandedId] = useState(null);
  const [joinFields, setJoinFields] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [requests, setRequests] = useState({});
  const [members, setMembers] = useState({});
  const [reports, setReports] = useState({});
  const [editing, setEditing] = useState({});
  const requestKey = `${tab}\u0000${query}\u0000${category}`;
  const requestKeyRef = useRef(requestKey);
  useEffect(() => {
    requestKeyRef.current = requestKey;
  }, [requestKey]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await chatApi.openCommunities({
        ...(tab === "mine" ? { mine: 1, ...(query ? { q: query } : {}) } : { q: query, ...(category ? { category } : {}) }),
        limit: 24,
      });
      if (requestKeyRef.current !== requestKey) return;
      setCommunities(result.results || []);
      setNextOffset(result.next_offset ?? null);
    } catch (cause) {
      if (requestKeyRef.current !== requestKey) return;
      setCommunities([]);
      setNextOffset(null);
      setError(errorMessage(cause, "OpenChat communities could not be loaded."));
    } finally {
      if (requestKeyRef.current === requestKey) setLoading(false);
    }
  }, [category, query, requestKey, tab]);

  const loadMore = async () => {
    if (nextOffset === null || loadingMore) return;
    const activeRequestKey = requestKey;
    setLoadingMore(true);
    try {
      const result = await chatApi.openCommunities({
        ...(tab === "mine" ? { mine: 1, ...(query ? { q: query } : {}) } : { q: query, ...(category ? { category } : {}) }),
        limit: 24,
        offset: nextOffset,
      });
      if (requestKeyRef.current !== activeRequestKey) return;
      setCommunities((current) => {
        const existing = new Set(current.map((item) => item.id));
        return [...current, ...(result.results || []).filter((item) => !existing.has(item.id))];
      });
      setNextOffset(result.next_offset ?? null);
    } catch (cause) {
      if (requestKeyRef.current !== activeRequestKey) return;
      toast.error(errorMessage(cause, "Couldn't load more communities."));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => refresh(), query.trim() ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, refresh]);

  useEffect(() => {
    const onChanged = () => refresh();
    window.addEventListener("mhtalk:openchat-updated", onChanged);
    return () => window.removeEventListener("mhtalk:openchat-updated", onChanged);
  }, [refresh]);

  const openCommunity = async (community) => {
    setBusyId(community.id);
    try {
      await loadRooms();
      app.openRoom(community.room_id);
    } catch {
      toast.error("Couldn't open this community chat.");
    } finally {
      setBusyId(null);
    }
  };

  const joinCommunity = async (community) => {
    const fields = joinFields[community.id] || {};
    if (community.join_mode === "CODE" && !fields.join_code?.trim()) {
      toast.error("Enter the community access code.");
      return;
    }
    setBusyId(community.id);
    try {
      const result = await chatApi.joinOpenCommunity(community.id, {
        display_name: fields.display_name || "",
        join_code: fields.join_code || "",
        answer: fields.answer || "",
      });
      if (result.state === "PENDING") {
        toast.success("Join request sent. An admin needs to approve it.");
        setTab("mine");
        window.dispatchEvent(new Event("mhtalk:openchat-updated"));
      } else {
        toast.success("You joined the community.");
        await openCommunity({ ...community, room_id: result.room_id });
      }
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't join this community."));
    } finally {
      setBusyId(null);
    }
  };

  const toggleRequests = async (community) => {
    if (requests[community.id]) {
      setRequests((current) => ({ ...current, [community.id]: null }));
      return;
    }
    try {
      const rows = await chatApi.openCommunityRequests(community.id);
      setRequests((current) => ({ ...current, [community.id]: rows }));
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't load join requests."));
    }
  };

  const decide = async (community, requestId, decision) => {
    setBusyId(community.id);
    try {
      await chatApi.decideOpenCommunityRequest(community.id, requestId, decision);
      const rows = await chatApi.openCommunityRequests(community.id);
      setRequests((current) => ({ ...current, [community.id]: rows }));
      toast.success(decision === "APPROVED" ? "Member approved." : "Request declined.");
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't update the join request."));
    } finally {
      setBusyId(null);
    }
  };

  const report = async (community, target = {}) => {
    const details = window.prompt(`Why are you reporting “${community.name}”? (optional)`);
    if (details === null) return;
    try {
      await chatApi.reportOpenCommunity(community.id, "OTHER", details, target);
      toast.success("Report sent for review.");
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't submit the report."));
    }
  };

  const toggleMembers = async (community) => {
    if (members[community.id]) {
      setMembers((current) => ({ ...current, [community.id]: null }));
      return;
    }
    try {
      const rows = await chatApi.openCommunityMembers(community.id);
      setMembers((current) => ({ ...current, [community.id]: rows }));
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't load community members."));
    }
  };

  const manageMember = async (community, member, action) => {
    const verb = action === "BAN" ? "ban" : action === "UNBAN" ? "lift the ban for" : action === "MAKE_ADMIN" ? "make an admin" : action === "REMOVE_ADMIN" ? "remove admin rights from" : "remove";
    if (!window.confirm(`${verb} ${member.display_name} ${action === "BAN" ? "from this community permanently" : "?"}`)) return;
    try {
      await chatApi.manageOpenCommunityMember(community.id, { user_id: member.user_id, action });
      const rows = await chatApi.openCommunityMembers(community.id);
      setMembers((current) => ({ ...current, [community.id]: rows }));
      toast.success(action === "BAN" ? "Member banned." : action === "UNBAN" ? "Ban lifted." : action === "MAKE_ADMIN" ? "Admin role assigned." : action === "REMOVE_ADMIN" ? "Admin role removed." : "Member removed.");
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't update this member."));
    }
  };

  const toggleReports = async (community) => {
    if (reports[community.id]) {
      setReports((current) => ({ ...current, [community.id]: null }));
      return;
    }
    try {
      const rows = await chatApi.openCommunityReports(community.id);
      setReports((current) => ({ ...current, [community.id]: rows }));
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't load community reports."));
    }
  };

  const decideReport = async (community, reportId, decision) => {
    try {
      await chatApi.decideOpenCommunityReport(community.id, reportId, decision);
      const rows = await chatApi.openCommunityReports(community.id);
      setReports((current) => ({ ...current, [community.id]: rows }));
      toast.success("Report review saved.");
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't update this report."));
    }
  };

  const leaveCommunity = async (community) => {
    if (!window.confirm(`Leave “${community.name}”? You can rejoin later unless the owner has banned you.`)) return;
    setBusyId(community.id);
    try {
      await chatApi.leaveGroup(community.room_id);
      await loadRooms();
      await refresh();
      toast.success("You left the community.");
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't leave this community."));
    } finally {
      setBusyId(null);
    }
  };

  const beginEdit = (community) => setEditing((current) => ({
    ...current,
    [community.id]: {
      name: community.name,
      description: community.description,
      category: community.category,
      guidelines: community.guidelines,
      join_mode: community.join_mode,
      join_question: community.join_question || "",
      tags: (community.tags || []).join(", "),
      searchable: community.searchable,
      preview_enabled: community.preview_enabled,
      join_code: "",
      photo: null,
    },
  }));

  const saveEdit = async (community) => {
    const values = editing[community.id];
    if (!values) return;
    const payload = values.photo ? new FormData() : { ...values };
    if (values.photo) {
      Object.entries(values).forEach(([key, value]) => {
        if (key === "photo") payload.append(key, value);
        else if (value !== null && value !== undefined) payload.append(key, typeof value === "boolean" ? String(value) : String(value));
      });
    }
    try {
      await chatApi.updateOpenCommunity(community.id, payload);
      setEditing((current) => ({ ...current, [community.id]: null }));
      await refresh();
      toast.success("Changes submitted for admin review.");
    } catch (cause) {
      toast.error(errorMessage(cause, "Couldn't save community settings."));
    }
  };

  return (
    <section className="panel openchat-panel">
      <PanelHeader title="OpenChat" actions={<IconButton icon={MessageSquarePlus} label="Create community" onClick={() => app.pushPanel("newOpenCommunity")} />} />
      <nav className="openchat-tabs" aria-label="OpenChat sections" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "discover"} className={tab === "discover" ? "is-active" : ""} onClick={() => setTab("discover")}>Discover</button>
        <button type="button" role="tab" aria-selected={tab === "mine"} className={tab === "mine" ? "is-active" : ""} onClick={() => setTab("mine")}>My OpenChats</button>
      </nav>
      <SearchInput value={query} onChange={setQuery} placeholder={tab === "discover" ? "Search communities" : "Search My OpenChats"} />
      <div className="panel__scroll">
        {tab === "discover" ? (
          <div className="openchat-categories" aria-label="Community categories">
            {CATEGORIES.map(([value, label]) => <button key={value || "all"} type="button" className={category === value ? "is-active" : ""} onClick={() => setCategory(value)}>{label}</button>)}
          </div>
        ) : null}
        {loading ? <div className="openchat-loading"><Spinner /> <span>Loading communities…</span></div> : error ? (
          <EmptyState icon={Search} title="Couldn't load OpenChat" text={error}><button type="button" className="btn btn--outline" onClick={refresh}>Retry</button></EmptyState>
        ) : communities.length ? (
          <div className="openchat-cards">
            {communities.map((community) => {
              const expanded = expandedId === community.id;
              const fields = joinFields[community.id] || {};
              return (
                <article className="openchat-card" key={community.id}>
                  <button type="button" className="openchat-card__main" onClick={() => setExpandedId(expanded ? null : community.id)} aria-expanded={expanded}>
                    <Avatar src={community.photo} name={community.name} group size={48} />
                    <span className="openchat-card__copy">
                      <strong>{community.name}</strong>
                      <span className="openchat-card__subtitle">{community.description || community.category_label} · {community.member_count} members</span>
                      <span className="openchat-card__meta">{community.category_label} · {JOIN_LABELS[community.join_mode] || "Community"}</span>
                    </span>
                    {expanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                  </button>
                  {expanded ? (
                    <div className="openchat-card__details">
                      {community.guidelines ? <div><strong>Guidelines</strong><p>{community.guidelines}</p></div> : <p>Check the community guidelines after joining and be respectful to other members.</p>}
                      {community.join_question ? <div><strong>Join question</strong><p>{community.join_question}</p></div> : null}
                      {community.tags?.length ? <div className="openchat-card__tags">{community.tags.map((tag) => <span key={tag}>#{tag}</span>)}</div> : null}
                      {community.state === "PENDING" ? <p className="openchat-card__status">Waiting for review before public discovery.</p> : null}
                      {community.has_pending_request ? <p className="openchat-card__status">Your join request is waiting for an admin.</p> : null}
                      {!community.is_member && !community.is_owner && !community.has_pending_request && community.state === "PUBLISHED" ? (
                        <>
                          <div className="openchat-card__identity"><label htmlFor={`community-name-${community.id}`}>Name in this community</label><input id={`community-name-${community.id}`} maxLength={50} value={fields.display_name || ""} onChange={(event) => setJoinFields((current) => ({ ...current, [community.id]: { ...current[community.id], display_name: event.target.value } }))} placeholder="Optional nickname" /></div>
                          {community.join_mode === "CODE" ? <div className="openchat-card__identity"><label htmlFor={`community-code-${community.id}`}>Community code</label><input id={`community-code-${community.id}`} type="password" autoComplete="off" value={fields.join_code || ""} onChange={(event) => setJoinFields((current) => ({ ...current, [community.id]: { ...current[community.id], join_code: event.target.value } }))} /></div> : null}
                          {community.join_mode === "APPROVAL" ? <div className="openchat-card__identity"><label htmlFor={`community-answer-${community.id}`}>{community.join_question || "Message to the admin (optional)"}</label><input id={`community-answer-${community.id}`} maxLength={500} required={Boolean(community.join_question)} value={fields.answer || ""} onChange={(event) => setJoinFields((current) => ({ ...current, [community.id]: { ...current[community.id], answer: event.target.value } }))} /></div> : null}
                        </>
                      ) : null}
                      <div className="openchat-card__actions">
                        {community.is_member ? <button type="button" className="btn btn--primary" disabled={busyId === community.id} onClick={() => openCommunity(community)}><Users size={16} /> Open chat</button> : null}
                        {community.is_member && !community.is_owner ? <button type="button" className="btn btn--outline" disabled={busyId === community.id} onClick={() => leaveCommunity(community)}>Leave community</button> : null}
                        {community.has_pending_request ? <button type="button" className="btn btn--outline" disabled={busyId === community.id} onClick={async () => { try { await chatApi.decideOpenCommunityRequest(community.id, community.pending_request_id, "CANCELLED"); await refresh(); toast.success("Join request cancelled."); } catch (cause) { toast.error(errorMessage(cause, "Couldn't cancel the request.")); } }}>Cancel request</button> : null}
                        {!community.is_member && !community.is_owner && !community.has_pending_request && community.state === "PUBLISHED" ? <button type="button" className="btn btn--primary" disabled={busyId === community.id} onClick={() => joinCommunity(community)}>{busyId === community.id ? <Spinner size={16} /> : community.join_mode === "APPROVAL" ? <UserPlus size={16} /> : <Check size={16} />} {community.join_mode === "APPROVAL" ? "Request to join" : "Join community"}</button> : null}
                        {community.is_admin ? <button type="button" className="btn btn--outline" onClick={() => toggleRequests(community)}><ShieldCheck size={16} /> Review requests</button> : null}
                        {community.is_admin ? <button type="button" className="btn btn--outline" onClick={() => toggleMembers(community)}><Users size={16} /> Manage members</button> : null}
                        {community.is_admin ? <button type="button" className="btn btn--outline" onClick={() => toggleReports(community)}><Flag size={16} /> Reports</button> : null}
                        {community.is_owner ? <button type="button" className="btn btn--outline" onClick={() => editing[community.id] ? setEditing((current) => ({ ...current, [community.id]: null })) : beginEdit(community)}><Pencil size={16} /> {editing[community.id] ? "Cancel edit" : "Edit community"}</button> : null}
                        {!community.is_owner ? <button type="button" className="openchat-report" onClick={() => report(community)} aria-label={`Report ${community.name}`}><Flag size={15} /> Report</button> : null}
                        {community.state === "PENDING" && community.is_owner ? <span className="openchat-card__badge">Pending review</span> : null}
                      </div>
                      {requests[community.id] ? <div className="openchat-requests">{requests[community.id].length ? requests[community.id].map((item) => <div className="openchat-request" key={item.id}><span><strong>{item.display_name}</strong>{item.answer ? <small>{item.answer}</small> : null}</span><button type="button" aria-label="Approve request" disabled={busyId === community.id} onClick={() => decide(community, item.id, "APPROVED")}><Check size={17} /></button><button type="button" aria-label="Decline request" disabled={busyId === community.id} onClick={() => decide(community, item.id, "REJECTED")}><X size={17} /></button></div>) : <p>No pending requests.</p>}</div> : null}
                      {members[community.id] ? <div className="openchat-requests"><strong>Members and roles</strong><p className="openchat-role-help">The owner controls community settings and admin roles. Admins can help review requests and reports.</p>{members[community.id].length ? members[community.id].map((member) => <div className="openchat-request" key={member.user_id}><span><strong>{member.display_name}{member.role === "OWNER" ? " · owner" : member.is_admin ? " · admin" : member.is_banned ? " · banned" : ""}</strong></span>{community.is_owner && !member.is_owner && !member.is_banned ? <button type="button" title={member.is_admin ? "Remove admin role" : "Assign admin role"} aria-label={`${member.is_admin ? "Remove admin rights from" : "Make admin"} ${member.display_name}`} onClick={() => manageMember(community, member, member.is_admin ? "REMOVE_ADMIN" : "MAKE_ADMIN")}><ShieldCheck size={16} /></button> : null}{!member.is_owner && !member.is_banned && (!member.is_admin || community.is_owner) ? <><button type="button" title="Remove member" aria-label={`Remove ${member.display_name}`} onClick={() => manageMember(community, member, "REMOVE")}><UserMinus size={16} /></button><button type="button" title="Ban member" aria-label={`Ban ${member.display_name}`} onClick={() => manageMember(community, member, "BAN")}><Ban size={16} /></button></> : null}{member.is_banned && community.is_owner ? <button type="button" title="Lift ban" aria-label={`Lift ban for ${member.display_name}`} onClick={() => manageMember(community, member, "UNBAN")}><Check size={16} /></button> : null}</div>) : <p>No community members.</p>}</div> : null}
                      {reports[community.id] ? <div className="openchat-requests"><strong>Open reports</strong>{reports[community.id].length ? reports[community.id].map((item) => <div className="openchat-request openchat-request--report" key={item.id}><span><strong>{item.reason}{item.target_display_name ? ` · ${item.target_display_name}` : item.target_message_id ? ` · message #${item.target_message_id}` : " · community"}</strong>{item.target_message_content ? <small>{item.target_message_content}</small> : null}{item.details ? <small>{item.details}</small> : null}</span><button type="button" aria-label="Mark report actioned" onClick={() => decideReport(community, item.id, "ACTIONED")}><Check size={16} /></button><button type="button" aria-label="Dismiss report" onClick={() => decideReport(community, item.id, "DISMISSED")}><X size={16} /></button></div>) : <p>No open reports.</p>}</div> : null}
                      {editing[community.id] ? <CommunityEditor community={community} value={editing[community.id]} onChange={(field, value) => setEditing((current) => ({ ...current, [community.id]: { ...current[community.id], [field]: value } }))} onSave={() => saveEdit(community)} /> : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState icon={tab === "mine" ? LockKeyhole : Search} title={query ? "No communities found" : tab === "mine" ? "No OpenChats yet" : "No communities to show yet"} text={query ? "Try another name or topic." : tab === "mine" ? "Communities you join and requests awaiting approval will appear here." : "Approved communities will appear here. Start one of your own."}>
            {!query ? <button type="button" className="btn btn--primary" onClick={() => app.pushPanel("newOpenCommunity")}><MessageSquarePlus size={16} /> Create community</button> : null}
          </EmptyState>
        )}
        {!loading && !error && nextOffset !== null ? <button type="button" className="btn btn--outline openchat-load-more" disabled={loadingMore} onClick={loadMore}>{loadingMore ? <Spinner size={16} /> : null}{loadingMore ? "Loading…" : "Load more communities"}</button> : null}
      </div>
    </section>
  );
}

function CommunityEditor({ community, value, onChange, onSave }) {
  return (
    <form className="openchat-editor" onSubmit={(event) => { event.preventDefault(); onSave(); }}>
      <strong>Edit community settings</strong>
      <label>Community name<input maxLength={80} value={value.name} onChange={(event) => onChange("name", event.target.value)} required /></label>
      <label>Description<textarea maxLength={255} rows={3} value={value.description} onChange={(event) => onChange("description", event.target.value)} /></label>
      <label>Category<select value={value.category} onChange={(event) => onChange("category", event.target.value)}>{CATEGORIES.filter(([key]) => key).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Community cover<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => onChange("photo", event.target.files?.[0] || null)} /></label>
      <label>Guidelines<textarea maxLength={3000} rows={3} value={value.guidelines} onChange={(event) => onChange("guidelines", event.target.value)} /></label>
      <label>Search tags<input value={value.tags} onChange={(event) => onChange("tags", event.target.value)} placeholder="Comma-separated tags" /></label>
      <label>Who can join?<select value={value.join_mode} onChange={(event) => onChange("join_mode", event.target.value)}><option value="OPEN">Anyone can join</option><option value="CODE">Community code</option><option value="APPROVAL">Admin approval</option></select></label>
      {value.join_mode === "CODE" ? <label>New join code<input type="password" maxLength={32} minLength={4} required={community.join_mode !== "CODE"} autoComplete="new-password" value={value.join_code} onChange={(event) => onChange("join_code", event.target.value)} placeholder={community.join_mode === "CODE" ? "Leave blank to keep current code" : "4–32 characters"} /></label> : null}
      {value.join_mode === "APPROVAL" ? <label>Question for people requesting to join<input maxLength={255} value={value.join_question} onChange={(event) => onChange("join_question", event.target.value)} placeholder="Optional" /></label> : null}
      <label className="openchat-editor__check"><input type="checkbox" checked={value.searchable} onChange={(event) => onChange("searchable", event.target.checked)} /> Show in OpenChat search</label>
      <label className="openchat-editor__check"><input type="checkbox" checked={value.preview_enabled} onChange={(event) => onChange("preview_enabled", event.target.checked)} /> Show description before joining</label>
      <p>Changes to published details go back through admin review before they appear in discovery.</p>
      <button type="submit" className="btn btn--primary"><Check size={16} /> Save and submit for review</button>
    </form>
  );
}
