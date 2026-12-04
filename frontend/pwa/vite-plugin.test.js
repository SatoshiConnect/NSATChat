import test from "node:test";
import assert from "node:assert/strict";
import { selectPrecacheFiles } from "./vite-plugin.js";

test("precache keeps the shell and offline chat dependency graph, not every feature chunk", () => {
  const bundle = {
    "assets/index.js": {
      type: "chunk",
      fileName: "assets/index.js",
      name: "index",
      isEntry: true,
      imports: ["assets/runtime.js", "assets/app-shared.js"],
      viteMetadata: { importedCss: new Set(["assets/index.css"]) },
    },
    "assets/runtime.js": {
      type: "chunk",
      fileName: "assets/runtime.js",
      name: "runtime",
      imports: [],
    },
    "assets/app-shared.js": {
      type: "chunk",
      fileName: "assets/app-shared.js",
      name: "app-shared",
      imports: ["assets/runtime.js"],
    },
    "assets/HomePanel.js": { type: "chunk", fileName: "assets/HomePanel.js", name: "HomePanel", imports: ["assets/app-shared.js"] },
    "assets/ChatListPanel.js": { type: "chunk", fileName: "assets/ChatListPanel.js", name: "ChatListPanel", imports: ["assets/app-shared.js"] },
    "assets/MobileChatsPanel.js": { type: "chunk", fileName: "assets/MobileChatsPanel.js", name: "MobileChatsPanel", imports: ["assets/app-shared.js"] },
    "assets/Conversation.js": {
      type: "chunk",
      fileName: "assets/Conversation.js",
      name: "Conversation",
      imports: ["assets/app-shared.js"],
      viteMetadata: { importedCss: new Set(["assets/conversation.css"]) },
    },
    "assets/TodayNewsPanel.js": { type: "chunk", fileName: "assets/TodayNewsPanel.js", name: "TodayNewsPanel", imports: [] },
    "assets/wallet.js": { type: "chunk", fileName: "assets/wallet.js", name: "wallet", imports: [] },
    "assets/qr-scanner.js": { type: "chunk", fileName: "assets/qr-scanner.js", name: "qr-scanner", imports: [] },
    "assets/ringtone.mp3": { type: "asset", fileName: "assets/ringtone.mp3", source: "audio" },
  };

  const files = selectPrecacheFiles(bundle);
  for (const file of [
    "/index.html",
    "/offline.html",
    "/assets/index.js",
    "/assets/index.css",
    "/assets/runtime.js",
    "/assets/app-shared.js",
    "/assets/HomePanel.js",
    "/assets/ChatListPanel.js",
    "/assets/MobileChatsPanel.js",
    "/assets/Conversation.js",
    "/assets/conversation.css",
  ]) assert.ok(files.includes(file), `${file} should be precached`);
  for (const file of ["/assets/TodayNewsPanel.js", "/assets/wallet.js", "/assets/qr-scanner.js", "/assets/ringtone.mp3"]) {
    assert.ok(!files.includes(file), `${file} should be cached only when used`);
  }
});

test("precache build fails when a required offline chat chunk is absent", () => {
  assert.throws(() => selectPrecacheFiles({
    "assets/index.js": { type: "chunk", fileName: "assets/index.js", name: "index", isEntry: true, imports: [] },
  }), /HomePanel chunk is missing/);
});
