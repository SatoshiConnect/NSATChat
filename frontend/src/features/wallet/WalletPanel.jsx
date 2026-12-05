import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, ArrowDownLeft, ArrowLeft, ArrowUpRight, Check, Copy, QrCode, RefreshCw, ShieldCheck, WalletCards, X } from "lucide-react";
import { walletApi } from "./api";
import { useApp } from "../../components/layout/AppContext";
import { toast } from "../../services/toast";
import { generateWalletKeypair, readEncryptedWalletRecord, readKeystoreMeta, saveDeviceEncryptedWallet, saveEncryptedWallet, unlockEncryptedWallet, unlockEncryptedWalletRecord, validateWalletSecret } from "./keystore";
import { walletAddressStorageKey } from "./storageKeys";
import { readWalletLinkChallenge, signWalletLinkChallenge } from "./walletLink";
import { buildSignedPayment, buildSignedSelfOpen, paymentPreflight, parsePositiveAmount } from "./transaction";
import { createWalletReceiptMessage } from "./paymentRequest";
import { sendText } from "../../store/actions";
import { useStore } from "../../store/store";
import MarketplaceCheckout from "./MarketplaceCheckout";

const ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const MAINNET = "NSAT Mainnet ; October 2026 ; bc3098829fffc717";

function loadAddress(ownerId) {
  try {
    const value = window.localStorage.getItem(walletAddressStorageKey(ownerId)) || "";
    if (ADDRESS_RE.test(value)) return value;
  } catch {
    // Continue with the encrypted keystore metadata when local storage is unavailable.
  }
  return readKeystoreMeta({ ownerId })?.address || "";
}

function exactAmount(value) {
  if (!/^\d+$/.test(String(value ?? ""))) return "—";
  return BigInt(value).toLocaleString("en-US");
}

function shortAddress(value) {
  return value ? `${value.slice(0, 9)}…${value.slice(-8)}` : "";
}

function formatDate(epoch) {
  const date = new Date(Number(epoch) * 1000);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium", timeStyle: "short",
  }).format(date);
}

function hasPendingGoogleWalletSetup() {
  try { return window.sessionStorage.getItem("satoshicore:wallet-first-login") === "1"; }
  catch { return false; }
}

function pendingAutoLinkKey(ownerId) {
  return `satoshicore:wallet-auto-link:v1:${encodeURIComponent(String(ownerId || ""))}`;
}

function readPendingAutoLink(ownerId) {
  try {
    const value = window.localStorage.getItem(pendingAutoLinkKey(ownerId)) || "";
    return ADDRESS_RE.test(value) ? value : "";
  } catch { return ""; }
}

function savePendingAutoLink(ownerId, address) {
  if (!ownerId || !ADDRESS_RE.test(address || "")) return;
  try { window.localStorage.setItem(pendingAutoLinkKey(ownerId), address); } catch { /* Best-effort retry marker; wallet remains local. */ }
}

function clearPendingAutoLink(ownerId) {
  try { window.localStorage.removeItem(pendingAutoLinkKey(ownerId)); } catch { /* No secret is stored in this marker. */ }
}

/**
 * NSATChat's first-party wallet surface. This is a new Messenger feature, not
 * an embedded route from wallet.satoshicore.org. Signing stays in this
 * browser; authenticated server routes verify and relay signed Mainnet XDR.
 */
export default function WalletPanel({ launch = null }) {
  const app = useApp();
  const ownerId = useStore((state) => state.me?.id);
  const addressKey = walletAddressStorageKey(ownerId);
  const [section, setSection] = useState(launch?.view === "send" ? "send" : launch?.view === "receive" ? "receive" : "overview");
  const [address, setAddress] = useState(() => loadAddress(ownerId));
  const initialAddressRef = useRef(address);
  const [ownsWallet, setOwnsWallet] = useState(() => {
    const ownedAddress = readKeystoreMeta({ ownerId })?.address;
    return Boolean(ownedAddress && ownedAddress === loadAddress(ownerId));
  });
  const [unlocked, setUnlocked] = useState(false);
  const [keyFlow, setKeyFlow] = useState("");
  const [autoWalletSetup, setAutoWalletSetup] = useState(hasPendingGoogleWalletSetup);
  const [pendingWallet, setPendingWallet] = useState(null);
  const [recoveryKey, setRecoveryKey] = useState("");
  const [walletPassword, setWalletPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState("");
  const [addressInput, setAddressInput] = useState("");
  const [wallet, setWallet] = useState(null);
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recipient, setRecipient] = useState("");
  const [requestAmount, setRequestAmount] = useState("");
  const [sendAmount, setSendAmount] = useState("");
  const [sendReview, setSendReview] = useState(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [txStatus, setTxStatus] = useState(null);
  const [selfOpenReview, setSelfOpenReview] = useState(null);
  const [selfOpenBusy, setSelfOpenBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [accountLink, setAccountLink] = useState({ loading: true, connected: false, address: "", error: "" });
  const [accountLinkExpanded, setAccountLinkExpanded] = useState(false);
  const [cloudBackup, setCloudBackup] = useState({ loading: true, available: false, synced: false });
  const [cloudBackupRecord, setCloudBackupRecord] = useState(null);
  const [custodyWallet, setCustodyWallet] = useState(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [selectedActivity, setSelectedActivity] = useState(null);
  const [activityStatus, setActivityStatus] = useState(null);
  const signingSecretRef = useRef("");
  const ownerIdRef = useRef(ownerId);
  const previousOwnerIdRef = useRef(ownerId);
  const componentMountedRef = useRef(true);
  useEffect(() => {
    const previous = previousOwnerIdRef.current;
    previousOwnerIdRef.current = ownerId;
    ownerIdRef.current = ownerId;
    if (previous === ownerId) return;
    signingSecretRef.current = "";
    setUnlocked(false);
    setCustodyWallet(null);
    setKeyFlow("");
    setKeyError("");
    setWallet(null);
    setQr("");
    setError("");
    setAccountLink({ loading: true, connected: false, address: "", error: "" });
    setCloudBackup({ loading: true, available: false, synced: false });
    const nextAddress = ownerId ? loadAddress(ownerId) : "";
    const ownedAddress = ownerId ? readKeystoreMeta({ ownerId })?.address : "";
    setAddress(nextAddress);
    setOwnsWallet(Boolean(ownedAddress && ownedAddress === nextAddress));
  }, [ownerId]);
  const postedReceiptHashesRef = useRef(new Set());
  const walletUnlockRef = useRef(null);
  const autoLinkAttemptRef = useRef("");
  const autoLinkInFlightRef = useRef(false);
  const [autoLinkRetry, setAutoLinkRetry] = useState(0);

  const provisionGoogleWallet = useCallback(async () => {
    const belongsToActiveOwner = () => componentMountedRef.current && ownerIdRef.current === ownerId;
    autoLinkInFlightRef.current = true;
    setAutoWalletSetup(true);
    setKeyBusy(true);
    setKeyError("");
    try {
      const walletResult = await walletApi.createCustody();
      if (!belongsToActiveOwner()) {
        return false;
      }
      const verified = validateWalletSecret(walletResult.secret);
      if (verified.address !== walletResult.address) throw new Error("wallet_address_mismatch");
      const secret = verified.secret;
      const saved = { address: verified.address };
      signingSecretRef.current = secret;
      setCustodyWallet({ address: saved.address });
      setAddress(saved.address);
      initialAddressRef.current = saved.address;
      setOwnsWallet(true);
      setUnlocked(true);
      setKeyFlow("");
      setPendingWallet(null);
      setCloudBackup({ loading: false, available: false, synced: false });
      try { window.localStorage.setItem(addressKey, saved.address); } catch { /* encrypted keystore remains authoritative */ }
      savePendingAutoLink(ownerId, saved.address);

      try {
        let challengeResponse;
        try {
          challengeResponse = await walletApi.linkStart();
        } catch {
          if (!belongsToActiveOwner()) {
            return false;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 250));
          if (!belongsToActiveOwner()) {
            return false;
          }
          challengeResponse = await walletApi.linkStart();
        }
        if (!belongsToActiveOwner()) {
          return false;
        }
        const { token, message } = readWalletLinkChallenge(challengeResponse.wallet_url);
        const signature = signWalletLinkChallenge(secret, saved.address, message);
        const linked = await walletApi.linkConfirm(token, saved.address, signature);
        if (!belongsToActiveOwner()) {
          return false;
        }
        if (!linked.connected || linked.address !== saved.address) throw new Error("wallet_link_unconfirmed");
        clearPendingAutoLink(ownerId);
        setAccountLink({ loading: false, connected: Boolean(linked.connected), address: linked.address || saved.address, error: "" });
      } catch {
        if (!belongsToActiveOwner()) {
          signingSecretRef.current = "";
          return false;
        }
        setAccountLink({ loading: false, connected: false, address: "", error: "Wallet was created on this device but account linking could not finish. Retry from Manage wallet." });
      } finally {
        signingSecretRef.current = "";
        setUnlocked(false);
        // Keep the server-owned key available to the authenticated session;
        // signingSecretRef is cleared if this is not still the active owner.
      }
      signingSecretRef.current = secret;
      setUnlocked(true);
      setCustodyWallet({ address: saved.address });
      setAutoWalletSetup(false);
      return true;
    } catch (failure) {
      setKeyError(failure?.response?.data?.code === "wallet_custody_unavailable"
        ? "Google wallet recovery is not enabled on this server. No wallet was created."
        : "Could not create the Google-linked wallet. No wallet was changed; check your connection and retry.");
      setKeyFlow("custody-error");
      return false;
    } finally {
      autoLinkInFlightRef.current = false;
      setAutoLinkRetry((value) => value + 1);
      setKeyBusy(false);
    }
  }, [addressKey, ownerId]);

  useEffect(() => {
    componentMountedRef.current = true;
    return () => {
      componentMountedRef.current = false;
      signingSecretRef.current = "";
    };
  }, []);

  useEffect(() => {
    if (keyFlow !== "unlock") return;
    walletUnlockRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    const passwordInput = walletUnlockRef.current?.querySelector("input[type='password']");
    passwordInput?.focus({ preventScroll: true });
  }, [keyFlow]);

  useEffect(() => {
    if (!selectedActivity) return undefined;
    const closeOnEscape = (event) => { if (event.key === "Escape") setSelectedActivity(null); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [selectedActivity]);

  useEffect(() => {
    let active = true;
    let firstGoogleLogin = false;
    let googleRecoveryLogin = false;
    try {
      firstGoogleLogin = window.sessionStorage.getItem("satoshicore:wallet-first-login") === "1";
      googleRecoveryLogin = window.sessionStorage.getItem("satoshicore:wallet-google-recovery") === "1";
    } catch { /* no automatic first-run hint */ }
    walletApi.linkMe().catch(() => null)
      .then(async (linkedAccount) => {
        if (linkedAccount?.connected && linkedAccount.address) clearPendingAutoLink(ownerId);
        if (active) {
          setAccountLink(linkedAccount
            ? { loading: false, connected: Boolean(linkedAccount.connected), address: linkedAccount.address || "", error: "" }
            : { loading: false, connected: false, address: "", error: "Wallet account status is temporarily unavailable." });
        }
        if (active && linkedAccount?.connected && linkedAccount.address && !initialAddressRef.current) {
          const legacyWallet = readKeystoreMeta({ ownerId, expectedAddress: linkedAccount.address });
          if (legacyWallet) {
            initialAddressRef.current = legacyWallet.address;
            setAddress(legacyWallet.address);
            setOwnsWallet(true);
            try { window.localStorage.setItem(addressKey, legacyWallet.address); } catch { /* scoped keystore is authoritative */ }
          }
        }
        let custodial = null;
        try {
          custodial = await walletApi.custodyMe();
        } catch (failure) {
          if (failure?.response?.status !== 404) throw failure;
        }
        if (!active) return { backupResult: null, custodial: null };
        if (custodial) {
          const verified = validateWalletSecret(custodial.secret);
          if (verified.address !== custodial.address) throw new Error("wallet_address_mismatch");
          const localAddress = readKeystoreMeta({ ownerId })?.address || loadAddress(ownerId);
          if (localAddress && localAddress !== verified.address) {
            setKeyFlow("custody-conflict");
            setKeyError("This Google account already has a different wallet address. The existing device wallet was kept unchanged.");
            return { backupResult: await walletApi.backupMe(), custodial: null };
          }
          setCustodyWallet({ address: verified.address });
          setAddress(verified.address);
          initialAddressRef.current = verified.address;
          setOwnsWallet(true);
          setUnlocked(true);
          setKeyFlow("");
          signingSecretRef.current = verified.secret;
          try { window.localStorage.setItem(addressKey, verified.address); } catch { /* custody remains authoritative */ }
        }
        return { backupResult: await walletApi.backupMe(), custodial };
      })
      .then(({ backupResult, custodial }) => {
        if (!active) return;
        const hasDeviceWallet = Boolean(readKeystoreMeta({ ownerId }) || loadAddress(ownerId));
        if (firstGoogleLogin) {
          try { window.sessionStorage.removeItem("satoshicore:wallet-first-login"); } catch { /* ignore */ }
        }
        if (googleRecoveryLogin) {
          try { window.sessionStorage.removeItem("satoshicore:wallet-google-recovery"); } catch { /* ignore */ }
        }
        const backup = backupResult?.backup;
        setCloudBackup({ loading: false, available: Boolean(backupResult?.available), synced: Boolean(backup) });
        if (custodial) {
          setAutoWalletSetup(false);
          setKeyBusy(false);
          return;
        }
        if (backup && !hasDeviceWallet) {
          setAutoWalletSetup(false);
          setKeyBusy(false);
          setCloudBackupRecord(backup);
          setKeyFlow("cloud-restore");
        } else if (!hasDeviceWallet) {
          void provisionGoogleWallet();
        } else {
          setAutoWalletSetup(false);
          setKeyBusy(false);
        }
      })
      .catch(() => {
        if (!active) return;
        if (firstGoogleLogin) {
          try { window.sessionStorage.removeItem("satoshicore:wallet-first-login"); } catch { /* ignore */ }
        }
        if (googleRecoveryLogin) {
          try { window.sessionStorage.removeItem("satoshicore:wallet-google-recovery"); } catch { /* ignore */ }
        }
        setCloudBackup({ loading: false, available: false, synced: false });
        if (!readKeystoreMeta({ ownerId }) && !loadAddress(ownerId)) {
          void provisionGoogleWallet();
        } else {
          setAutoWalletSetup(false);
          setKeyBusy(false);
        }
      });
    return () => { active = false; };
  }, [addressKey, ownerId, provisionGoogleWallet]);

  useEffect(() => {
    const retryWhenOnline = () => {
      autoLinkAttemptRef.current = "";
      setAutoLinkRetry((value) => value + 1);
    };
    window.addEventListener("online", retryWhenOnline);
    return () => window.removeEventListener("online", retryWhenOnline);
  }, []);

  useEffect(() => {
    if (!ownerId || !address || !ownsWallet || accountLink.loading || accountLink.connected || autoLinkInFlightRef.current
      || readPendingAutoLink(ownerId) !== address) return undefined;
    const attemptKey = `${ownerId}:${address}`;
    if (autoLinkAttemptRef.current === attemptKey) return undefined;
    autoLinkAttemptRef.current = attemptKey;
    let active = true;
    setLinkBusy(true);
    void (async () => {
      let secret = signingSecretRef.current;
      if (!secret) {
        const restored = await unlockEncryptedWallet("", { ownerId, expectedAddress: address });
        secret = restored.secret;
      }
      if (!active || ownerIdRef.current !== ownerId) return;
      const challengeResponse = await walletApi.linkStart();
      if (!active || ownerIdRef.current !== ownerId) return;
      const { token, message } = readWalletLinkChallenge(challengeResponse.wallet_url);
      const signature = signWalletLinkChallenge(secret, address, message);
      const linked = await walletApi.linkConfirm(token, address, signature);
      if (!active || ownerIdRef.current !== ownerId) return;
      if (!linked.connected || linked.address !== address) throw new Error("wallet_link_unconfirmed");
      clearPendingAutoLink(ownerId);
      setAccountLink({ loading: false, connected: true, address, error: "" });
    })().catch(() => {
      if (active && ownerIdRef.current === ownerId) setAccountLink((current) => ({ ...current, error: "Automatic linking will retry when the connection returns." }));
    }).finally(() => {
      if (active && ownerIdRef.current === ownerId) setLinkBusy(false);
    });
    return () => { active = false; };
  }, [accountLink.connected, accountLink.loading, address, autoLinkRetry, ownsWallet, ownerId]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setSection(launch?.view === "send" ? "send" : launch?.view === "receive" ? "receive" : "overview");
      setRequestAmount(launch?.amount || "");
      setSendAmount(launch?.amount || "");
      setRecipient(ADDRESS_RE.test(launch?.to || "") ? launch.to : "");
    });
    if (launch?.roomId && !launch?.to) {
      walletApi.chatRecipient(launch.roomId)
        .then((peer) => {
          if (!active) return;
          if (peer?.network !== MAINNET || !ADDRESS_RE.test(peer.address || "")) return;
          if (!launch.to) setRecipient(peer.address);
        })
        .catch(() => { if (active && !launch?.to) setRecipient(""); });
    }
    return () => { active = false; };
  }, [launch]);

  useEffect(() => {
    let active = true;
    if (!address) return () => { active = false; };

    Promise.resolve().then(() => {
      if (!active) return null;
      setBusy(true);
      setError("");
      return walletApi.read(address);
    })
      .then((result) => {
        if (!active || !result) return;
        if (result?.network !== MAINNET || result?.address !== address) throw new Error("mainnet_unverified");
        setWallet(result);
      })
      .catch((failure) => {
        if (!active) return;
        setWallet(null);
        const code = failure?.response?.data?.code;
        setError(code === "wallet_unavailable" || code === "mainnet_unverified"
          ? "NSAT Mainnet is temporarily unavailable. Your address is still saved on this device."
          : "That address could not be verified on NSAT Mainnet.");
      })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [address, refreshKey]);

  useEffect(() => {
    let active = true;
    if (!address || section !== "receive") return () => { active = false; };
    import("qrcode").then(({ default: QRCode }) => QRCode.toDataURL(address, {
      width: 224, margin: 1, errorCorrectionLevel: "M",
      color: { dark: "#111827", light: "#ffffff" },
    })).then((data) => { if (active) setQr(data); }).catch(() => { if (active) setQr(""); });
    return () => { active = false; };
  }, [address, section]);

  const history = useMemo(() => Array.isArray(wallet?.history) ? wallet.history : [], [wallet]);

  const saveAddress = async (event) => {
    event.preventDefault();
    const value = addressInput.trim().toUpperCase();
    if (!ADDRESS_RE.test(value)) {
      setError("Enter a valid NSAT public address (starts with G).");
      return;
    }
    try { window.localStorage.setItem(addressKey, value); } catch { /* The view still works for this session. */ }
    setWallet(null);
    setQr("");
    setError("");
    setAddress(value);
    setOwnsWallet(readKeystoreMeta({ ownerId })?.address === value);
    setAddressInput("");
  };

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address);
      toast.success("NSAT address copied.");
    } catch {
      toast.error("Could not copy this address. Select and copy it instead.");
    }
  };

  const beginCreateWallet = () => {
    setKeyError("");
    setRecoveryKey("");
    setWalletPassword("");
    setPasswordConfirm("");
    setBackupConfirmed(false);
    setPendingWallet(generateWalletKeypair());
    setKeyFlow("create");
  };

  const persistWallet = async (secret) => {
    setKeyBusy(true);
    setKeyError("");
    try {
      const validated = validateWalletSecret(secret);
      const custody = await walletApi.importCustody(validated.secret, validated.address);
      if (custody.address !== validated.address) throw new Error("wallet_address_mismatch");
      const saved = await saveDeviceEncryptedWallet(custody.secret, { ownerId });
      setCustodyWallet({ address: saved.address });
      signingSecretRef.current = custody.secret;
      setAddress(saved.address);
      setOwnsWallet(true);
      setUnlocked(true);
      try { window.localStorage.setItem(addressKey, saved.address); } catch { /* Keystore remains the source of truth. */ }
      setKeyFlow("");
      setPendingWallet(null);
      setRecoveryKey("");
      setWalletPassword("");
      setPasswordConfirm("");
      setSection("overview");
      setCloudBackup({ loading: false, available: false, synced: false });
      try {
        const challengeResponse = await walletApi.linkStart();
        const { token, message } = readWalletLinkChallenge(challengeResponse.wallet_url);
        const signature = signWalletLinkChallenge(custody.secret, saved.address, message);
        const linked = await walletApi.linkConfirm(token, saved.address, signature);
        setAccountLink({ loading: false, connected: Boolean(linked.connected), address: linked.address || saved.address, error: "" });
      } catch {
        setAccountLink({ loading: false, connected: false, address: "", error: "Wallet created. Connect it to your account to enable verified purchases and chat transfers." });
      }
    } catch (failure) {
      setKeyError(failure?.response?.data?.code === "wallet_custody_unavailable"
        ? "Google wallet recovery is not enabled on this server. No wallet was changed."
        : failure?.response?.data?.code === "wallet_already_exists"
          ? "This Google account already has a different wallet. No wallet was changed."
          : "The wallet could not be secured. Its existing address was not changed.");
    } finally {
      setKeyBusy(false);
    }
  };

  const submitCreateWallet = async (event) => {
    event.preventDefault();
    if (!pendingWallet) return;
    await persistWallet(pendingWallet.secret);
  };

  const beginRecoveryBackup = async () => {
    setKeyError("");
    let secret = signingSecretRef.current;
    if (!secret) {
      try {
        const restored = await unlockEncryptedWallet("", { ownerId });
        secret = restored.secret;
        signingSecretRef.current = secret;
        setUnlocked(true);
      } catch {
        setKeyError("");
        setKeyFlow("unlock");
        return;
      }
    }
    setPendingWallet({ address, secret });
    setBackupConfirmed(false);
    setWalletPassword("");
    setPasswordConfirm("");
    setKeyFlow("backup");
  };

  const submitRecoveryBackup = async (event) => {
    event.preventDefault();
    if (!pendingWallet || !backupConfirmed) return;
    setKeyBusy(true);
    setKeyError("");
    try {
      const saved = await saveEncryptedWallet(pendingWallet.secret, walletPassword, { ownerId });
      await walletApi.saveBackup(saved.record);
      signingSecretRef.current = pendingWallet.secret;
      setUnlocked(true);
      setCloudBackup({ loading: false, available: true, synced: true });
      setPendingWallet(null);
      setWalletPassword("");
      setPasswordConfirm("");
      setKeyFlow("");
      toast.success("Encrypted Google wallet backup is ready.");
    } catch (failure) {
      const code = failure?.response?.data?.code;
      setKeyError(failure?.message === "wallet_password_invalid"
        ? "Use a password with at least 10 characters."
        : code === "google_account_required"
          ? "Sign in with Google to save this encrypted wallet backup."
          : "The encrypted backup could not be saved. Your wallet remains on this device; try again when online.");
    } finally {
      setKeyBusy(false);
    }
  };

  const submitRestoreWallet = async (event) => {
    event.preventDefault();
    setKeyError("");
    if (walletPassword !== passwordConfirm) {
      setKeyError("The passwords do not match.");
      return;
    }
    await persistWallet(recoveryKey.trim().toUpperCase());
  };

  const submitUnlockWallet = async (event) => {
    event.preventDefault();
    setKeyBusy(true);
    setKeyError("");
    try {
      let knownCustodyWallet = custodyWallet;
      let custodyRecovery = null;
      if (!knownCustodyWallet || knownCustodyWallet.address !== address) {
        try {
          custodyRecovery = await walletApi.custodyMe();
          knownCustodyWallet = { address: custodyRecovery.address };
          setCustodyWallet(knownCustodyWallet);
        } catch (failure) {
          if (failure?.response?.status !== 404) throw failure;
        }
      }
      if (knownCustodyWallet?.address === address) {
        const recovered = custodyRecovery || await walletApi.custodyMe();
        const verified = validateWalletSecret(recovered.secret);
        if (verified.address !== address || recovered.address !== address) throw new Error("wallet_address_mismatch");
        signingSecretRef.current = verified.secret;
        setUnlocked(true);
        setWalletPassword("");
        setKeyFlow("");
        return;
      }
      const restored = await unlockEncryptedWallet(walletPassword, { ownerId });
      signingSecretRef.current = restored.secret;
      setUnlocked(true);
      // One-time migration keeps the exact existing address. Once imported,
      // future Google sessions restore this key without its local password.
      try {
        const migrated = await walletApi.importCustody(restored.secret, restored.address);
        if (migrated.address !== restored.address) throw new Error("wallet_address_mismatch");
        setCustodyWallet({ address: restored.address });
      } catch (migrationError) {
        setError(migrationError?.response?.data?.code === "wallet_already_exists"
          ? "This Google account already has a different wallet. Your existing device wallet remains unchanged."
          : "Wallet opened on this device. Google recovery could not be set up; your address and local wallet were not changed.");
      }
      if (cloudBackup.available && !cloudBackup.synced && accountLink.connected && accountLink.address === restored.address) {
        const record = readEncryptedWalletRecord({ ownerId });
        if (record) {
          try {
            await walletApi.saveBackup(record);
            setCloudBackup({ loading: false, available: true, synced: true });
          } catch { setCloudBackup((current) => ({ ...current, synced: false })); }
        }
      }
      setWalletPassword("");
      setKeyFlow("");
    } catch {
      setKeyError("That password did not unlock this wallet.");
    } finally {
      setKeyBusy(false);
    }
  };

  const submitCloudRestore = async (event) => {
    event.preventDefault();
    if (!cloudBackupRecord) return;
    setKeyBusy(true);
    setKeyError("");
    try {
      const restored = await unlockEncryptedWalletRecord(walletPassword, cloudBackupRecord);
      const custody = await walletApi.importCustody(restored.secret, restored.address);
      if (custody.address !== restored.address) throw new Error("wallet_address_mismatch");
      const deviceCopy = await saveDeviceEncryptedWallet(custody.secret, { ownerId });
      setCustodyWallet({ address: custody.address });
      signingSecretRef.current = custody.secret;
      setAddress(deviceCopy.address);
      setOwnsWallet(true);
      setUnlocked(true);
      try { window.localStorage.setItem(addressKey, deviceCopy.address); } catch { /* keystore remains saved */ }
      setCloudBackup({ loading: false, available: false, synced: false });
      setWalletPassword("");
      setKeyFlow("");
    } catch {
      setKeyError("That wallet password could not decrypt the Google backup.");
    } finally {
      setKeyBusy(false);
    }
  };

  const lockWallet = () => {
    signingSecretRef.current = "";
    setUnlocked(false);
    setKeyFlow("");
    setWalletPassword("");
  };

  const connectWalletToAccount = async () => {
    setError("");
    if (!ownsWallet) {
      setError("A view-only address cannot be connected. Restore or create a wallet you control first.");
      return;
    }
    if (!signingSecretRef.current || !unlocked) {
      setKeyError("");
      setKeyFlow("unlock");
      return;
    }
    setLinkBusy(true);
    try {
      const challengeResponse = await walletApi.linkStart();
      const { token, message } = readWalletLinkChallenge(challengeResponse.wallet_url);
      const signature = signWalletLinkChallenge(signingSecretRef.current, address, message);
      const result = await walletApi.linkConfirm(token, address, signature);
      if (!result.connected || result.address !== address) throw new Error("wallet_link_unconfirmed");
      clearPendingAutoLink(ownerId);
      setAccountLink({ loading: false, connected: Boolean(result.connected), address: result.address || address, error: "" });
      if (cloudBackup.available && !cloudBackup.synced) {
        const record = readEncryptedWalletRecord({ ownerId });
        if (record?.address === address) {
          try {
            await walletApi.saveBackup(record);
            setCloudBackup({ loading: false, available: true, synced: true });
          } catch { setCloudBackup((current) => ({ ...current, synced: false })); }
        }
      }
      toast.success("NSAT wallet connected to your SatoshiCore account.");
    } catch (failure) {
      const code = failure?.response?.data?.code || failure?.message || "";
      const messages = {
        wallet_already_linked: "Another NSAT wallet is already linked to this account. Disconnect it before connecting a different one.",
        wallet_address_in_use: "This NSAT wallet is linked to another SatoshiCore account.",
        wallet_signature_invalid: "Wallet ownership could not be verified. Unlock the wallet and try again.",
        wallet_link_expired: "The link request expired. Start again to connect your wallet.",
        wallet_address_mismatch: "The unlocked wallet does not match this address.",
      };
      setError(messages[code] || "The wallet could not be connected to your account. Try again.");
    } finally {
      setLinkBusy(false);
    }
  };

  const disconnectWalletFromAccount = async () => {
    setLinkBusy(true);
    try {
      const result = await walletApi.unlink();
      clearPendingAutoLink(ownerId);
      setAccountLink({ loading: false, connected: Boolean(result.connected), address: result.address || "", error: "" });
      setConfirmUnlink(false);
      toast.success("NSAT wallet disconnected from your SatoshiCore account.");
    } catch {
      setError("The wallet could not be disconnected right now. Try again.");
    } finally {
      setLinkBusy(false);
    }
  };

  const reviewSend = async (event) => {
    event.preventDefault();
    setError("");
    setTxStatus(null);
    if (!ownsWallet) { setError("This address is view-only. Restore or create a wallet you control to send NSAT."); return; }
    if (!signingSecretRef.current || !unlocked) { setKeyError(""); setKeyFlow("unlock"); return; }
    const destination = recipient.trim().toUpperCase();
    let amount;
    try { amount = parsePositiveAmount(sendAmount); }
    catch (failure) { setError(failure.message === "amount_whole_number_required" ? "Enter a whole number of NSAT." : "Enter an amount greater than zero within the per transfer limit."); return; }
    setSendBusy(true);
    try {
      const state = await walletApi.preflight(address, destination);
      if (state.network !== MAINNET || state.source !== address || state.destination !== destination) throw new Error("The Mainnet account response did not match this transfer.");
      const prepared = paymentPreflight({
        sourceAddress: address,
        destinationAddress: destination,
        amount,
        balance: state.balance,
        sequence: state.sequence,
        baseFee: state.fee,
        baseReserve: state.base_reserve,
        destinationExists: state.destination_exists,
        destinationCreationMinimum: state.destination_creation_minimum,
        accountReserveFloor: state.account_reserve_floor,
      });
      setSendReview({ state, prepared, destination, amount: prepared.amount.toString() });
    } catch (failure) {
      const code = failure?.response?.data?.code;
      const message = code === "source_account_not_found" ? "This wallet has no funded Mainnet account yet. Receive NSAT before sending." : code === "mainnet_unverified" ? "NSAT Mainnet could not be verified. Sending is paused." : code === "invalid_destination_address" ? "Enter a valid NSAT recipient address." : failure?.message || "Could not prepare this transfer.";
      setError(message);
    } finally { setSendBusy(false); }
  };

  const checkConfirmation = async (hash, submittedAt, { poll = false, transfer = null, operation = "payment" } = {}) => {
    setTxStatus({ hash, state: "pending", submittedAt, transfer, operation });
    const deadline = Date.now() + (poll ? 90_000 : 12_000);
    do {
      try {
        const result = await walletApi.confirmation(hash, submittedAt);
        if (result.hash !== hash) throw new Error("Confirmation hash mismatch");
        if (result.status === "confirmed" && result.success === true) {
          setTxStatus({ hash, state: "confirmed", result, transfer, operation });
          setRefreshKey((value) => value + 1);
          if (launch?.roomId && transfer && !postedReceiptHashesRef.current.has(hash)) {
            postedReceiptHashesRef.current.add(hash);
            const receipt = createWalletReceiptMessage({ hash, address: transfer.destination, amount: transfer.amount, ledger: result.ledger ?? "" });
            void sendText(launch.roomId, receipt, null, { linkPreview: false });
          }
          return;
        }
        if (result.status === "failed" || (result.status === "confirmed" && result.success === false)) {
          setTxStatus({ hash, state: "failed", result, transfer, operation });
          setRefreshKey((value) => value + 1);
          return;
        }
        setTxStatus({ hash, state: result.status === "pending" ? "pending" : "unknown", result, submittedAt, transfer, operation });
        if (!poll || Date.now() >= deadline || ["unknown", "not_found"].includes(result.status)) return;
      } catch {
        setTxStatus((current) => current?.hash === hash ? { ...current, state: "unknown", submittedAt } : current);
        if (!poll || Date.now() >= deadline) return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 2_000));
    } while (Date.now() < deadline);
    setTxStatus((current) => current?.hash === hash && current.state === "pending" ? { ...current, state: "unknown", submittedAt } : current);
  };

  const checkActivityStatus = async (item) => {
    setActivityStatus((current) => ({
      hash: item.hash,
      loading: true,
      status: current?.hash === item.hash ? current.status : item.success ? "confirmed" : "unknown",
      ledger: current?.hash === item.hash ? current.ledger : item.ledger,
      result_code: current?.hash === item.hash ? current.result_code : item.result_code,
      error: "",
    }));
    try {
      const result = await walletApi.confirmation(item.hash, item.close_time);
      const statusValue = result.status === "confirmed" && result.success === false ? "failed" : result.status;
      setActivityStatus((current) => current?.hash === item.hash ? {
        hash: item.hash,
        loading: false,
        status: statusValue,
        ledger: result.ledger,
        result_code: result.result_code,
        reason: result.reason,
        error: "",
      } : current);
    } catch {
      setActivityStatus((current) => current?.hash === item.hash ? {
        ...current,
        loading: false,
        error: "Could not refresh chain status. Showing the latest activity data available.",
      } : current);
    }
  };

  const openActivityDetails = (item) => {
    setSelectedActivity(item);
    void checkActivityStatus(item);
  };

  const submitTransfer = async () => {
    if (!sendReview || !signingSecretRef.current || !unlocked) return;
    setSendBusy(true);
    setError("");
    let signed = null;
    const submittedAt = Math.floor(Date.now() / 1000);
    try {
      const latest = await walletApi.preflight(address, sendReview.destination);
      const previous = sendReview.state;
      if (latest.network !== MAINNET || latest.source !== address || latest.destination !== sendReview.destination
        || latest.balance !== previous.balance || latest.sequence !== previous.sequence
        || latest.fee !== previous.fee || latest.base_reserve !== previous.base_reserve
        || latest.destination_exists !== previous.destination_exists
        || latest.destination_creation_minimum !== previous.destination_creation_minimum
        || latest.account_reserve_floor !== previous.account_reserve_floor
        || latest.protocol_version !== previous.protocol_version) {
        setSendReview(null);
        throw new Error("Account balance, sequence, network fee, or recipient state changed. Review the transfer again.");
      }
      signed = await buildSignedPayment({ secret: signingSecretRef.current, destinationAddress: sendReview.destination, preflight: sendReview.prepared });
      const response = await walletApi.submit(signed.envelopeXdr);
      if (!["PENDING", "DUPLICATE"].includes(String(response.status || "").toUpperCase())) {
        if (response.status === "ERROR") {
          setTxStatus({ hash: signed.hash, state: "failed", detail: "The NSAT node rejected this signed transaction." });
          setSendReview(null);
          return;
        }
        setTxStatus({ hash: signed.hash, state: "unknown", submittedAt });
        setSendReview(null);
        return;
      }
      setSendReview(null);
      const transfer = { destination: sendReview.destination, amount: sendReview.amount };
      setTxStatus({ hash: signed.hash, state: "pending", submittedAt, transfer });
      void checkConfirmation(signed.hash, submittedAt, { poll: true, transfer });
    } catch (failure) {
      if (signed) {
        // A timeout after submission may be ambiguous. Never sign a replacement or rebroadcast automatically.
        setSendReview(null);
        setTxStatus({ hash: signed.hash, state: "unknown", submittedAt, transfer: { destination: sendReview.destination, amount: sendReview.amount } });
      } else setError(failure?.message || "The transfer was not signed or submitted.");
    } finally { setSendBusy(false); }
  };

  const reviewSelfOpen = async () => {
    setError("");
    if (!ownsWallet) {
      setError("Only the wallet owner can open this address. Restore the wallet key on this device first.");
      return;
    }
    if (!signingSecretRef.current || !unlocked) {
      setKeyError("");
      setKeyFlow("unlock");
      return;
    }
    setSelfOpenBusy(true);
    try {
      const policy = await walletApi.selfOpenPreflight(address);
      if (policy.network !== MAINNET || policy.address !== address || policy.account_exists || !policy.available) {
        throw new Error("free_account_open_unavailable");
      }
      setSelfOpenReview(policy);
    } catch (failure) {
      const code = failure?.response?.data?.code || failure?.message;
      setError(code === "free_account_open_unavailable" || code === "self_open_unavailable"
        ? "Free wallet activation is not available on the current Mainnet policy. No payment was sent."
        : code === "self_open_account_already_exists"
          ? "This wallet is already open. Refresh its Mainnet balance."
          : "Could not verify free wallet activation on NSAT Mainnet. No payment was sent.");
    } finally {
      setSelfOpenBusy(false);
    }
  };

  const submitSelfOpen = async () => {
    if (!selfOpenReview || !signingSecretRef.current || !unlocked || selfOpenBusy) return;
    setSelfOpenBusy(true);
    setError("");
    let signed = null;
    const submittedAt = Math.floor(Date.now() / 1000);
    try {
      const latest = await walletApi.selfOpenPreflight(address);
      if (latest.network !== MAINNET || latest.address !== address || latest.account_exists || !latest.available
        || latest.protocol_version !== selfOpenReview.protocol_version) {
        setSelfOpenReview(null);
        throw new Error("Mainnet account status or free-open policy changed. Review again.");
      }
      signed = await buildSignedSelfOpen({ secret: signingSecretRef.current, address });
      const response = await walletApi.submit(signed.envelopeXdr);
      if (!["PENDING", "DUPLICATE"].includes(String(response.status || "").toUpperCase())) {
        if (response.status === "ERROR") {
          setSelfOpenReview(null);
          setTxStatus({ hash: signed.hash, state: "failed", operation: "self_open" });
          return;
        }
        setSelfOpenReview(null);
        setTxStatus({ hash: signed.hash, state: "unknown", submittedAt, operation: "self_open" });
        return;
      }
      setSelfOpenReview(null);
      void checkConfirmation(signed.hash, submittedAt, { poll: true, operation: "self_open" });
    } catch (failure) {
      if (signed) {
        setSelfOpenReview(null);
        setTxStatus({ hash: signed.hash, state: "unknown", submittedAt, operation: "self_open" });
      } else {
        const code = failure?.response?.data?.code || failure?.message;
        setError(code === "self_open_unavailable" || code === "self_open_account_already_exists"
          ? "The wallet activation state changed. Refresh Mainnet status and try again."
          : failure?.message || "The free wallet activation was not signed or submitted.");
      }
    } finally {
      setSelfOpenBusy(false);
    }
  };

  const getCheckoutSigningSession = useCallback(() => ({
    secret: unlocked ? signingSecretRef.current : "",
    address: unlocked ? address : "",
  }), [address, unlocked]);

  if (launch?.orderId) {
    return <MarketplaceCheckout
      orderId={launch.orderId}
      onDone={() => app.setSection(launch.checkoutReturnSection || "marketplace")}
      signingAddress={unlocked ? address : ""}
      walletSessionReady={unlocked}
      getSigningSession={getCheckoutSigningSession}
    />;
  }

  const actions = [
    { key: "send", label: "Send", icon: ArrowUpRight },
    { key: "receive", label: "Receive", icon: ArrowDownLeft },
    { key: "activity", label: "Activity", icon: Activity },
  ];

  return (
    <section className="wallet-native" aria-label="SatoshiCore NSAT Wallet">
      <header className="wallet-native__header">
        <button type="button" className="wallet-native__back" onClick={() => app.setSection("chats")}>
          <ArrowLeft size={18} /> <span>Back to chat</span>
        </button>
        <div className="wallet-native__brand"><WalletCards size={19} /><strong>Wallet</strong><span>NSAT Mainnet</span></div>
        <button type="button" className="wallet-native__refresh" onClick={() => address && setRefreshKey((value) => value + 1)} disabled={!address || busy} aria-label="Refresh wallet">
          <RefreshCw size={18} className={busy ? "is-spinning" : ""} />
        </button>
      </header>

      <div className="wallet-native__body">
        {keyFlow === "backup" && pendingWallet ? <form className="wallet-native__key-form" onSubmit={submitRecoveryBackup}>
          <h2>Back up your wallet</h2>
          <p>{accountLink.connected
            ? "Your wallet is created and linked. Save this recovery key to restore it on another device. The Google backup is encrypted with the password you choose below."
            : "Your wallet is created on this device. Its account link is not confirmed yet. Save this recovery key to restore it on another device; the Google backup is encrypted with the password you choose below."}</p>
          <code className="wallet-native__recovery-key">{pendingWallet.secret}</code>
          <label className="wallet-native__check"><input type="checkbox" checked={backupConfirmed} onChange={(event) => setBackupConfirmed(event.target.checked)} /> I saved this recovery key somewhere safe.</label>
          <label>Wallet recovery password<input type="password" autoComplete="new-password" minLength={10} value={walletPassword} onChange={(event) => setWalletPassword(event.target.value)} placeholder="At least 10 characters" required /></label>
          <label>Confirm password<input type="password" autoComplete="new-password" value={passwordConfirm} onChange={(event) => setPasswordConfirm(event.target.value)} required /></label>
          <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => { setKeyFlow(""); setPendingWallet(null); }}>Do this later</button><button type="submit" className="btn btn--primary" disabled={!backupConfirmed || keyBusy}>{keyBusy ? "Saving encrypted backup…" : "Save backup"}</button></div>
          {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
        </form> : !address ? (
          <div className="wallet-native__welcome">
            <div className="wallet-native__mark"><WalletCards size={30} /></div>
            <p className="wallet-native__eyebrow">SATOSHICORE WALLET</p>
            <h1>Your NSAT wallet, inside chat</h1>
            <p className="wallet-native__lead">Create a device-secured wallet, restore one, or watch a public address.</p>
            {autoWalletSetup ? <p className="wallet-native__privacy" role="status">Setting up your NSAT wallet automatically for this Google account…</p> : null}
            {!keyFlow && !autoWalletSetup ? <div className="wallet-native__key-actions">
              <button type="button" className="btn btn--primary" onClick={beginCreateWallet}>Create new wallet</button>
              <button type="button" className="btn btn--secondary" onClick={() => { setKeyError(""); setKeyFlow("restore"); }}>Restore with recovery key</button>
              <button type="button" className="wallet-native__text-button" onClick={() => setKeyFlow("watch")}>View a public address</button>
            </div> : null}

            {keyFlow === "cloud-restore" && cloudBackupRecord ? <form className="wallet-native__key-form" onSubmit={submitCloudRestore}>
              <h2>Restore wallet with Google</h2>
              <p>This encrypted backup belongs to your signed-in Google account. Enter the wallet password you created when setting it up; Google sign-in alone cannot decrypt the key.</p>
              <p className="wallet-native__privacy">Address: {shortAddress(cloudBackupRecord.address)} · The server only returns encrypted data.</p>
              <label>Wallet recovery password<input type="password" autoComplete="current-password" value={walletPassword} onChange={(event) => setWalletPassword(event.target.value)} required /></label>
              <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => setKeyFlow("")}>Cancel</button><button type="submit" className="btn btn--primary" disabled={keyBusy}>{keyBusy ? "Decrypting…" : "Restore wallet"}</button></div>
              {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
            </form> : null}

            {cloudBackup.loading ? <p className="wallet-native__privacy">Checking for a wallet backup linked to this Google account…</p> : null}

            {keyFlow === "create" && pendingWallet ? <form className="wallet-native__key-form" onSubmit={submitCreateWallet}>
              <h2>Create Google-linked wallet</h2>
              <p>Your Google account controls access and recovery for this wallet. SatoshiCore stores its signing key encrypted and can recover it. You will not need a separate wallet password.</p>
              <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => { setKeyFlow(""); setPendingWallet(null); }}>Cancel</button><button type="submit" className="btn btn--primary" disabled={keyBusy}>{keyBusy ? "Creating…" : "Create wallet"}</button></div>
              {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
            </form> : null}

            {keyFlow === "restore" ? <form className="wallet-native__key-form" onSubmit={submitRestoreWallet}>
              <h2>Restore wallet</h2>
              <label>Recovery key<input value={recoveryKey} onChange={(event) => setRecoveryKey(event.target.value)} placeholder="S…" autoCapitalize="characters" autoComplete="off" spellCheck="false" required /></label>
              <p className="wallet-native__privacy">The key will be linked to your signed-in Google account. This is custodial: SatoshiCore can recover it.</p>
              <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => setKeyFlow("")}>Cancel</button><button type="submit" className="btn btn--primary" disabled={keyBusy}>{keyBusy ? "Restoring…" : "Restore and link Google wallet"}</button></div>
              {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
            </form> : null}

            {keyFlow === "unlock" ? <form className="wallet-native__key-form" onSubmit={submitUnlockWallet}>
              <h2>Unlock wallet</h2>
              {custodyWallet?.address === address ? <>
                <p className="wallet-native__privacy">This wallet is linked to your signed-in Google account. Google sign-in is the only account verification needed to restore it.</p>
                <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => setKeyFlow("")}>Cancel</button><button type="submit" className="btn btn--primary" disabled={keyBusy}>{keyBusy ? "Unlocking…" : "Unlock with Google"}</button></div>
              </> : <>
                {readKeystoreMeta({ ownerId })?.deviceProtected ? <p className="wallet-native__privacy">Unlock this device-protected wallet once to move the same address into Google recovery. Future devices will use Google sign-in only.</p>
                  : <><p className="wallet-native__privacy">This existing wallet is still protected by its original device password. Enter it once to move the same address into Google recovery; future devices will use Google sign-in only.</p>
                    <label>Wallet password on this device<input type="password" autoComplete="current-password" value={walletPassword} onChange={(event) => setWalletPassword(event.target.value)} required /></label></>}
                <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => setKeyFlow("")}>Cancel</button><button type="submit" className="btn btn--primary" disabled={keyBusy}>{keyBusy ? "Unlocking…" : readKeystoreMeta({ ownerId })?.deviceProtected ? "Unlock device and move to Google" : "Unlock and move to Google"}</button></div>
              </>}
              {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
            </form> : null}

            {keyFlow === "custody-error" ? <section className="wallet-native__key-form" role="alert">
              <h2>Google wallet setup is unavailable</h2>
              <p>{keyError}</p>
              <button type="button" className="btn btn--primary" disabled={keyBusy} onClick={() => void provisionGoogleWallet()}>{keyBusy ? "Setting up…" : "Try again"}</button>
            </section> : null}

            {keyFlow === "watch" ? <>
            <form className="wallet-native__address-form" onSubmit={saveAddress}>
              <label htmlFor="native-wallet-address">NSAT public address</label>
              <input id="native-wallet-address" value={addressInput} onChange={(event) => setAddressInput(event.target.value)} placeholder="G…" autoCapitalize="characters" autoComplete="off" spellCheck="false" />
              <button type="submit" className="btn btn--primary">View wallet</button>
            </form>
            <button type="button" className="wallet-native__text-button" onClick={() => setKeyFlow("")}>Back</button>
            <p className="wallet-native__privacy"><ShieldCheck size={16} /> This view-only mode never asks for a recovery key.</p>
            </> : null}
            {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
            {error ? <p className="wallet-native__error" role="alert">{error}</p> : null}
            <p className="wallet-native__availability">Your recovery key stays on this device. Transfers are signed locally and are public and irreversible.</p>
          </div>
        ) : (
          <>
            <div className="wallet-native__account-row">
              <div><span className="wallet-native__eyebrow">YOUR NSAT ADDRESS</span><strong title={address}>{shortAddress(address)}</strong></div>
              <button type="button" className="wallet-native__icon-button" aria-label="Copy address" onClick={copyAddress}><Copy size={17} /></button>
              {ownsWallet ? <button type="button" className="wallet-native__lock-button" onClick={() => unlocked ? lockWallet() : (setKeyError(""), setKeyFlow("unlock"))}>{unlocked ? "Lock" : "Unlock"}</button> : null}
            </div>

            <div className={`wallet-native__account-link${accountLinkExpanded ? " is-expanded" : ""}`}>
              <div className="wallet-native__account-summary" role="status">
                <strong>{accountLink.loading ? "Checking account connection…" : accountLink.connected ? "Wallet linked" : "Wallet not linked"}</strong>
                <button type="button" className="wallet-native__text-button" aria-expanded={accountLinkExpanded} onClick={() => setAccountLinkExpanded((expanded) => !expanded)}>
                  {accountLinkExpanded ? "Done" : "Manage"}
                </button>
              </div>
              {accountLinkExpanded ? <div className="wallet-native__account-details">
                <span>{accountLink.connected && accountLink.address === address
                  ? "Marketplace purchases and chat transfers can use this verified address."
                  : accountLink.connected
                    ? `Linked address ${shortAddress(accountLink.address)} differs from this device wallet.`
                    : "Link this wallet to buy marketplace items and enable verified wallet features in chat."}</span>
                {accountLink.error ? <span className="wallet-native__link-error">{accountLink.error}</span> : null}
                {accountLink.connected
                  ? confirmUnlink ? <div className="wallet-native__link-actions"><button type="button" className="wallet-native__text-button" onClick={() => setConfirmUnlink(false)}>Keep linked</button><button type="button" className="wallet-native__text-button is-danger" onClick={disconnectWalletFromAccount} disabled={linkBusy}>Disconnect</button></div>
                    : <button type="button" className="wallet-native__text-button" onClick={() => setConfirmUnlink(true)}>Disconnect</button>
                  : <button type="button" className="btn btn--secondary" onClick={connectWalletToAccount} disabled={linkBusy || accountLink.loading}>{linkBusy ? "Connecting…" : unlocked ? "Connect wallet" : "Unlock & connect"}</button>}
              </div> : null}
            </div>
            {cloudBackup.synced ? <p className="wallet-native__privacy">Encrypted Google wallet backup is up to date.</p>
              : cloudBackup.available ? <>
                <p className="wallet-native__privacy">{readKeystoreMeta({ ownerId })?.deviceProtected ? "This wallet is protected on this device. Set up an encrypted Google backup to restore it on another device." : "Google backup is not synced yet. Unlock the wallet while online to sync its encrypted backup."}</p>
                {ownsWallet ? <button type="button" className="wallet-native__text-button" onClick={beginRecoveryBackup}>Set up encrypted Google backup</button> : null}
              </>
                : null}
            {keyError && keyFlow !== "unlock" ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}

            {keyFlow === "unlock" ? <form ref={walletUnlockRef} className="wallet-native__inline-unlock wallet-native__inline-unlock--top" onSubmit={submitUnlockWallet}>
              {custodyWallet?.address === address ? <p className="wallet-native__privacy">Google sign-in verifies this linked wallet. No separate wallet password is needed.</p>
                : readKeystoreMeta({ ownerId })?.deviceProtected
                  ? <p className="wallet-native__privacy">This device-protected wallet can be unlocked only on this device.</p>
                  : <><label>Wallet password on this device<input type="password" autoComplete="current-password" value={walletPassword} onChange={(event) => setWalletPassword(event.target.value)} required /></label><p className="wallet-native__privacy">This existing wallet needs its original device password once to move the same address into Google recovery.</p></>}
              <button type="submit" className="btn btn--primary" disabled={keyBusy}>{keyBusy ? "Unlocking…" : custodyWallet?.address === address ? "Unlock with Google" : "Unlock"}</button>
              {keyError ? <p className="wallet-native__error" role="alert">{keyError}</p> : null}
            </form> : null}

            <section className="wallet-native__balance-card" aria-label="Wallet balance">
              <div className="wallet-native__balance-label"><span>NSAT balance</span><span className="wallet-native__network-dot" />{wallet?.account_status === "active" ? "Mainnet" : wallet?.account_status === "not_found" ? "Not activated" : "Checking"}</div>
              <strong>{busy ? "…" : wallet?.account_status === "active" ? exactAmount(wallet.balance) : wallet?.account_status === "not_found" ? "0" : "—"}</strong>
              <span>NSAT · whole units</span>
            </section>

            {wallet?.account_status === "not_found" ? (
              <section className="wallet-native__self-open" aria-label="Free wallet activation">
                <div><strong>This wallet is not open on Mainnet yet</strong><p>Its owner can open it with a zero balance and zero network fee. No 200,000,000 NSAT first payment is required.</p></div>
                {ownsWallet
                  ? <button type="button" className="btn btn--primary" onClick={reviewSelfOpen} disabled={selfOpenBusy}>{selfOpenBusy ? "Checking Mainnet…" : unlocked ? "Activate wallet for free" : "Unlock to activate free"}</button>
                  : <span className="wallet-native__muted">Only the wallet owner can sign the free activation.</span>}
              </section>
            ) : null}

            <div className="wallet-native__actions">
              {actions.map(({ key, label, icon: Icon }) => (
                <button type="button" key={key} className={section === key ? "is-active" : ""} aria-label={key === "activity" && section === "activity" ? "Return to wallet overview" : label} onClick={() => setSection((current) => key === "activity" && current === "activity" ? "overview" : key)}>
                  <span><Icon size={20} /></span>{label}
                </button>
              ))}
            </div>

            {error ? <p className="wallet-native__error" role="alert">{error}</p> : null}

            {txStatus?.operation === "self_open" ? <div className={`wallet-native__tx-status is-${txStatus.state}`} role="status"><strong>{txStatus.state === "confirmed" ? "Wallet opened on Mainnet" : txStatus.state === "failed" ? "Wallet activation failed" : txStatus.state === "pending" ? "Opening wallet on Mainnet…" : "Activation status unknown — do not submit again yet"}</strong><code>{txStatus.hash}</code>{txStatus.result?.ledger ? <span>Ledger #{txStatus.result.ledger}</span> : null}{txStatus.result?.result_code ? <span>{txStatus.result.result_code}</span> : null}{["unknown", "pending"].includes(txStatus.state) ? <button type="button" className="wallet-native__text-button" onClick={() => checkConfirmation(txStatus.hash, txStatus.submittedAt, { operation: "self_open" })}>Check status</button> : null}</div> : null}

            {section === "overview" ? (
              <section className="wallet-native__activity">
                <div className="wallet-native__section-title"><h2>Recent activity</h2><button type="button" onClick={() => setSection("activity")}>See all</button></div>
                {history.length ? history.slice(0, 5).map((item) => <ActivityRow key={item.hash} item={item} onClick={() => openActivityDetails(item)} />) : <div className="wallet-native__empty">{busy ? "Loading activity…" : "No transactions to show yet."}</div>}
              </section>
            ) : null}

            {section === "activity" ? (
              <section className="wallet-native__activity">
                <div className="wallet-native__section-title"><h2>Activity</h2><button type="button" className="wallet-native__activity-back" onClick={() => setSection("overview")}><ArrowLeft size={16} /> Wallet overview</button></div>
                {wallet?.history_status === "unavailable" ? <div className="wallet-native__notice">Transaction history is temporarily unavailable. The balance above is read from Mainnet.</div> : null}
                {history.length ? history.map((item) => <ActivityRow key={item.hash} item={item} onClick={() => openActivityDetails(item)} />) : <div className="wallet-native__empty">{busy ? "Loading activity…" : "No transactions to show yet."}</div>}
              </section>
            ) : null}

            {section === "receive" ? (
              <section className="wallet-native__receive">
                <div className="wallet-native__section-title"><h2>Receive NSAT</h2></div>
                <p>Share this address with someone who wants to send you NSAT.</p>
                <div className="wallet-native__qr">{qr ? <img src={qr} alt="QR code for NSAT receive address" /> : <QrCode size={40} />}</div>
                <code>{address}</code>
                <button type="button" className="btn btn--primary" onClick={copyAddress}><Copy size={16} /> Copy address</button>
                <p className="wallet-native__privacy"><ShieldCheck size={16} /> Check the NSAT network before sending. Transfers are public and irreversible.</p>
              </section>
            ) : null}

            {section === "send" ? (
              <section className="wallet-native__send">
                <div className="wallet-native__section-title"><h2>Send NSAT</h2></div>
                {recipient ? <p className="wallet-native__recipient">Chat recipient <code>{shortAddress(recipient)}</code></p> : null}
                {requestAmount ? <p className="wallet-native__recipient">Requested amount <strong>{exactAmount(requestAmount)} NSAT</strong></p> : null}
                {ownsWallet ? <form className="wallet-native__send-form" onSubmit={reviewSend}>
                  <label>Recipient NSAT address<input value={recipient} onChange={(event) => setRecipient(event.target.value.toUpperCase())} placeholder="G…" autoCapitalize="characters" autoComplete="off" spellCheck="false" required /></label>
                  <label>Amount (whole NSAT)<input inputMode="numeric" value={sendAmount} onChange={(event) => setSendAmount(event.target.value)} placeholder="0" required /></label>
                  {!unlocked ? <button type="button" className="btn btn--secondary" onClick={() => setKeyFlow("unlock")}>Unlock wallet to send</button> : <button type="submit" className="btn btn--primary" disabled={sendBusy}>{sendBusy ? "Checking Mainnet…" : "Review transfer"}</button>}
                </form> : <div className="wallet-native__notice"><ShieldCheck size={18} /><span>This is a view-only address. Restore or create a wallet you control to send NSAT.</span></div>}
                <p className="wallet-native__availability">The transfer is signed on this device. Before signing, NSATChat checks the Mainnet identity, live fee, latest sequence and balance, recipient address, and the current account reserve policy.</p>
                {error ? <p className="wallet-native__error" role="alert">{error}</p> : null}
                {sendReview ? <div className="wallet-native__review" role="dialog" aria-modal="true" aria-label="Review NSAT transfer">
                  <h3>Review transfer</h3><dl><div><dt>To</dt><dd>{sendReview.destination}</dd></div><div><dt>Amount</dt><dd>{exactAmount(sendReview.amount)} NSAT</dd></div><div><dt>Network fee</dt><dd>{exactAmount(sendReview.prepared.fee)} NSAT</dd></div><div><dt>Total debit</dt><dd>{exactAmount(sendReview.prepared.total.toString())} NSAT</dd></div><div><dt>Network</dt><dd>Verified NSAT Mainnet</dd></div>{sendReview.prepared.create ? <div><dt>Account setup</dt><dd>Create new recipient account</dd></div> : null}</dl>
                  {sendReview.prepared.create ? <p>The recipient address has no account yet. This transfer will create it with the amount shown above. NSATChat applies the live Mainnet account reserve policy.</p> : null}
                  <p>Transfers are public and irreversible. Check the full recipient address before approving.</p>
                  <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => setSendReview(null)}>Cancel</button><button type="button" className="btn btn--primary" onClick={submitTransfer} disabled={sendBusy}>{sendBusy ? "Signing and submitting…" : "Confirm and send"}</button></div>
                </div> : null}
                {txStatus && txStatus.operation !== "self_open" ? <div className={`wallet-native__tx-status is-${txStatus.state}`} role="status"><strong>{txStatus.state === "confirmed" ? "Confirmed on Mainnet" : txStatus.state === "failed" ? "Transfer failed" : txStatus.state === "pending" ? "Waiting for Mainnet confirmation…" : "Status unknown — do not send again yet"}</strong><code>{txStatus.hash}</code>{txStatus.result?.ledger ? <span>Ledger #{txStatus.result.ledger}</span> : null}{txStatus.result?.result_code ? <span>{txStatus.result.result_code}</span> : null}{["unknown", "pending"].includes(txStatus.state) ? <button type="button" className="wallet-native__text-button" onClick={() => checkConfirmation(txStatus.hash, txStatus.submittedAt, { transfer: txStatus.transfer })}>Check status</button> : null}</div> : null}
              </section>
            ) : null}

            {selectedActivity ? <div className="wallet-native__activity-dialog" role="presentation" onClick={() => setSelectedActivity(null)}>
              <section className="wallet-native__activity-dialog-card" role="dialog" aria-modal="true" aria-labelledby="wallet-activity-dialog-title" onClick={(event) => event.stopPropagation()}>
                <div className="wallet-native__activity-dialog-heading"><h2 id="wallet-activity-dialog-title">Transaction details</h2><button type="button" className="wallet-native__icon-button" aria-label="Close transaction details" onClick={() => setSelectedActivity(null)}><X size={20} /></button></div>
                <div className="wallet-native__activity-dialog-status">
                  <span className={`wallet-native__status-indicator is-${activityStatus?.status || "unknown"}`} />
                  <strong>{activityStatus?.loading ? "Checking NSAT Mainnet…" : activityStatus?.status === "confirmed" ? "Confirmed on NSAT Mainnet" : activityStatus?.status === "failed" ? "Failed on NSAT Mainnet" : activityStatus?.status === "pending" ? "Pending on NSAT Mainnet" : activityStatus?.status === "not_found" ? "Not found on NSAT Mainnet" : "Status unavailable"}</strong>
                </div>
                {activityStatus?.error ? <p className="wallet-native__activity-dialog-error" role="status">{activityStatus.error}</p> : null}
                <dl className="wallet-native__activity-facts">
                  <div><dt>Amount</dt><dd>{selectedActivity.direction === "in" ? "+" : selectedActivity.direction === "out" ? "−" : ""}{exactAmount(selectedActivity.amount)} NSAT</dd></div>
                  <div><dt>Type</dt><dd>{selectedActivity.direction === "in" ? "Received" : selectedActivity.direction === "out" ? "Sent" : "Self transfer"}</dd></div>
                  <div><dt>Date</dt><dd>{formatDate(selectedActivity.close_time)}</dd></div>
                  {selectedActivity.counterparty ? <div><dt>Address</dt><dd>{selectedActivity.counterparty}</dd></div> : null}
                  {activityStatus?.ledger ? <div><dt>Ledger</dt><dd>#{activityStatus.ledger}</dd></div> : null}
                  {activityStatus?.result_code ? <div><dt>Result</dt><dd>{activityStatus.result_code}</dd></div> : null}
                  <div className="wallet-native__activity-hash"><dt>Transaction hash</dt><dd>{selectedActivity.hash}</dd></div>
                </dl>
                <div className="wallet-native__activity-dialog-actions">
                  <button type="button" className="btn btn--secondary" onClick={() => void checkActivityStatus(selectedActivity)} disabled={activityStatus?.loading}><RefreshCw size={16} className={activityStatus?.loading ? "is-spinning" : ""} /> Refresh status</button>
                  <button type="button" className="btn btn--primary" onClick={() => setSelectedActivity(null)}>Done</button>
                </div>
              </section>
            </div> : null}

            {selfOpenReview ? <div className="wallet-native__review" role="dialog" aria-modal="true" aria-label="Review free wallet activation">
              <h3>Open this wallet for free?</h3><dl><div><dt>Wallet</dt><dd>{shortAddress(address)}</dd></div><div><dt>Starting balance</dt><dd>0 NSAT</dd></div><div><dt>Network fee</dt><dd>0 NSAT</dd></div><div><dt>Mainnet ledger version</dt><dd>{selfOpenReview.protocol_version}</dd></div></dl>
              <p>This signs only the NSAT Core self-open operation for this wallet. It sends no NSAT and costs 0 NSAT. Google sign-in controls access to this wallet.</p>
              <div className="wallet-native__key-buttons"><button type="button" className="btn btn--secondary" onClick={() => setSelfOpenReview(null)} disabled={selfOpenBusy}>Cancel</button><button type="button" className="btn btn--primary" onClick={submitSelfOpen} disabled={selfOpenBusy}>{selfOpenBusy ? "Opening wallet…" : "Open wallet for free"}</button></div>
            </div> : null}
            {ownsWallet ? <button type="button" className="wallet-native__change" onClick={lockWallet}>Lock this device wallet</button> : <button type="button" className="wallet-native__change" onClick={() => { try { window.localStorage.removeItem(addressKey); } catch { /* ignore */ } setAddress(""); setWallet(null); setQr(""); setSection("overview"); }}>Change or clear viewed address</button>}
          </>
        )}
      </div>
    </section>
  );
}

function ActivityRow({ item, onClick }) {
  const isIncoming = item.direction === "in";
  const label = isIncoming ? "Received" : item.direction === "out" ? "Sent" : "Self transfer";
  return (
    <button type="button" className="wallet-native__activity-row" onClick={onClick} aria-label={`${label} ${exactAmount(item.amount)} NSAT. View transaction status`}>
      <div className={`wallet-native__activity-icon ${isIncoming ? "is-in" : ""}`}>{isIncoming ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}</div>
      <div className="wallet-native__activity-main"><strong>{label}</strong><span>{formatDate(item.close_time)}</span><small>{item.counterparty ? shortAddress(item.counterparty) : item.kind}</small></div>
      <div className="wallet-native__activity-amount"><strong className={isIncoming ? "is-in" : ""}>{isIncoming ? "+" : "−"}{exactAmount(item.amount)}</strong><span>NSAT</span></div>
      {item.success ? <Check size={14} className="wallet-native__success" aria-label="Confirmed" /> : null}
    </button>
  );
}
