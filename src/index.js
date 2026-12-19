const { isWatched, parsePlayback, parseStreamPlayback } = require("./core.js");

const {
  core,
  event,
  global: globalAPI,
  menu,
  mpv,
  preferences,
  sidebar,
  utils,
} = iina;

const minimumVersion = [1, 4, 0];
const currentVersion = String(core.getVersion().iina || "0");
const version = currentVersion.split(".").slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
const compatible = version.some(
  (part, index) => part > minimumVersion[index] && version.slice(0, index).every((value, i) => value === minimumVersion[i]),
) || version.every((part, index) => part === minimumVersion[index]);

const runtime = {
  compatible,
  core,
  currentVersion,
  detectedKey: "",
  evaluate,
  fileLoaded: false,
  globalAPI,
  isWatched,
  menu,
  mpv,
  parsePlayback,
  parseStreamPlayback,
  pollTimer: null,
  preferences,
  sequence: 0,
  session: null,
  sidebar,
  sidebarLoaded: false,
  snapshot: "",
  state: null,
  updateUI,
  utils,
  windowInitialized: false,
};

runtime.openItem = menu.item("Open AniList Sync", () => runtime.sidebar.show());
menu.addItem(runtime.openItem);

function send(runtime, { confirmation, ...action }) {
  if (confirmation && !runtime.utils.ask(confirmation)) return;
  runtime.globalAPI.postMessage("anilist-sync", action);
}

function updateUI(runtime) {
  if (!runtime.state) return;
  runtime.openItem.title = runtime.state.actionCount
    ? `Open AniList Sync (${runtime.state.actionCount})`
    : "Open AniList Sync";
  runtime.menu.forceUpdate();
  if (runtime.sidebarLoaded) {
    runtime.sidebar.postMessage("state", {
      ...runtime.state,
      compatibilityError: runtime.compatible
        ? ""
        : `AniList Sync requires IINA 1.4.0 or newer (found ${runtime.currentVersion}).`,
    });
  }
}

function pollState(runtime) {
  const raw = runtime.preferences.get("runtimeState");
  if (!raw || raw === runtime.snapshot) return;
  try {
    const nextState = JSON.parse(raw);
    const wasEnabled = runtime.state?.enabled;
    runtime.snapshot = raw;
    runtime.state = nextState;
    runtime.updateUI(runtime);
    if (nextState.enabled && wasEnabled !== true) runtime.evaluate(runtime);
    if (nextState.notice?.id && nextState.notice.id !== runtime.noticeId) {
      if (runtime.noticeId !== undefined && runtime.core.window.loaded) {
        runtime.core.osd(nextState.notice.message);
      }
      runtime.noticeId = nextState.notice.id;
    }
  } catch (_) {
    // The global entry may be between writes; keep the last valid snapshot.
  }
}

function endSession(runtime) {
  if (!runtime.session) return;
  send(runtime, { action: "session-end", sessionId: runtime.session.id });
  runtime.session = null;
}

function streamTitle(runtime) {
  const forced = runtime.mpv?.getString?.("force-media-title");
  if (typeof forced === "string" && forced.trim()) return forced.trim();
  const title = runtime.core.status.title;
  return typeof title === "string" ? title.trim() : "";
}

function playbackKey(runtime) {
  const isNetwork = Boolean(runtime.core.status.isNetworkResource);
  const url = String(runtime.core.status.url || "");
  const title = isNetwork ? streamTitle(runtime) : "";
  return `${isNetwork ? "stream" : "file"}\0${url}\0${title}`;
}

function detectFile(runtime) {
  endSession(runtime);
  if (!runtime.fileLoaded || !runtime.compatible || runtime.core.status.idle) return;
  if (!runtime.core.video.tracks.length && !runtime.core.status.videoWidth) return;
  const isNetwork = Boolean(runtime.core.status.isNetworkResource);
  const url = runtime.core.status.url;
  const title = isNetwork ? streamTitle(runtime) : "";
  runtime.detectedKey = `${isNetwork ? "stream" : "file"}\0${String(url || "")}\0${title}`;
  const parsed = isNetwork
    ? runtime.parseStreamPlayback({ title, url })
    : runtime.parsePlayback(url);
  if (!parsed) return;
  runtime.session = {
    id: `${Date.now().toString(36)}-${++runtime.sequence}`,
    sent: false,
    ...parsed,
  };
  const { sent, ...safeSession } = runtime.session;
  send(runtime, { action: "session", session: safeSession });
  evaluate(runtime);
}

function maybeDetectFile(runtime) {
  if (!runtime.fileLoaded || !runtime.compatible || runtime.core.status.idle) return;
  const key = playbackKey(runtime);
  if (runtime.session) {
    if (runtime.core.status.isNetworkResource && key !== runtime.detectedKey) detectFile(runtime);
    return;
  }
  if (key !== runtime.detectedKey) detectFile(runtime);
}

function evaluate(runtime) {
  if (!runtime.session || runtime.session.sent || !runtime.state?.enabled) return;
  if (!runtime.isWatched(
    runtime.core.status.position || 0,
    runtime.core.status.duration || 0,
    runtime.core.status.paused,
  )) return;
  runtime.session.sent = true;
  const { sent, ...item } = runtime.session;
  send(runtime, { action: "watched", item: { ...item, sessionId: runtime.session.id } });
}

function initWindow(runtime) {
  if (runtime.windowInitialized) {
    send(runtime, { action: "request-state" });
    pollState(runtime);
    return;
  }
  runtime.windowInitialized = true;
  runtime.sidebar.loadFile("ui/sidebar/index.html");
  runtime.sidebar.onMessage("command", (data) => {
    send(runtime, data);
    if (data?.action === "request-state") {
      runtime.snapshot = "";
      pollState(runtime);
    }
  });
  runtime.sidebarLoaded = true;
  send(runtime, { action: "request-state" });
  pollState(runtime);
  runtime.pollTimer = setInterval(() => {
    pollState(runtime);
    maybeDetectFile(runtime);
    evaluate(runtime);
  }, 250);
  runtime.pollTimer.unref?.();
}

event.on("iina.window-loaded", () => initWindow(runtime));
// ASVS 2.3.1: wait for loaded metadata before evaluating a new file's progress.
event.on("iina.file-started", () => {
  runtime.fileLoaded = false;
  runtime.detectedKey = "";
  endSession(runtime);
});
event.on("iina.file-loaded", () => {
  runtime.fileLoaded = true;
  runtime.detectedKey = "";
  detectFile(runtime);
});
event.on("mpv.duration.changed", () => {
  maybeDetectFile(runtime);
  evaluate(runtime);
});
event.on("mpv.time-pos.changed", () => evaluate(runtime));
event.on("mpv.pause.changed", () => evaluate(runtime));
event.on("mpv.end-file", () => {
  runtime.fileLoaded = false;
  runtime.detectedKey = "";
  endSession(runtime);
});
event.on("iina.window-will-close", () => {
  runtime.fileLoaded = false;
  runtime.detectedKey = "";
  runtime.windowInitialized = false;
  if (runtime.pollTimer) {
    clearInterval(runtime.pollTimer);
    runtime.pollTimer = null;
  }
  endSession(runtime);
});

if (runtime.core.window?.loaded) {
  initWindow(runtime);
  if (!runtime.core.status.idle && (runtime.core.status.url || runtime.core.status.title)) {
    runtime.fileLoaded = true;
    detectFile(runtime);
  }
}
