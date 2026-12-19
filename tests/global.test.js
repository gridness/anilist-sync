const test = require("node:test");
const assert = require("node:assert/strict");

test("full reset clears persisted state and overwrites the Keychain token", async () => {
  const callbacks = {};
  const snapshots = [];
  let keychain = "stored-token";
  let persisted = JSON.stringify({
    schema: 1,
    enabled: true,
    account: { id: 1, name: "Viewer" },
    matches: { show: { mediaId: 4, title: "Show", offset: 0 } },
    ignored: { other: "Other" },
    pending: [{ id: "pending", seriesKey: "show" }],
    confirmations: {},
    corrections: [],
    history: [{ id: "record", kind: "sync" }],
  });
  global.iina = {
    console: { error() {} },
    global: {
      onMessage: (name, callback) => (callbacks[name] = callback),
    },
    http: {
      async post(_url, options) {
        if (options.data.query.includes("Viewer")) {
          return { statusCode: 200, data: { data: { Viewer: { id: 1, name: "Viewer" } } } };
        }
        throw new Error("Unexpected request");
      },
    },
    preferences: {
      get: (key) => (key === "state" ? persisted : key === "anilistClientId" ? "123" : ""),
      set: (key, value) => {
        if (key === "state") persisted = value;
        if (key === "runtimeState") snapshots.push(JSON.parse(value));
      },
      sync() {},
    },
    utils: {
      keyChainRead: () => keychain,
      keyChainWrite: (_service, _account, value) => {
        keychain = value;
        return true;
      },
      open() {},
    },
  };

  const path = require.resolve("../src/global.js");
  delete require.cache[path];
  require(path);
  callbacks["anilist-sync"]({ action: "reset" }, "player");
  await new Promise((resolve) => setTimeout(resolve, 20));

  const last = snapshots.at(-1);
  assert.equal(keychain, "");
  assert.equal(persisted, "");
  assert.equal(last.connected, false);
  assert.deepEqual(last.matches, []);
  assert.deepEqual(last.ignored, []);
  assert.deepEqual(last.pending, []);
  assert.deepEqual(last.history, []);
  assert.equal(last.notice, null);
  assert.doesNotMatch(JSON.stringify(snapshots), /stored-token/);

  delete global.iina;
  delete require.cache[path];
});

test("watched episodes queue distinctly across sessions and legacy pending entries", async (t) => {
  const callbacks = {};
  const snapshots = [];
  let persisted = JSON.stringify({
    schema: 1,
    enabled: true,
    account: { id: 1, name: "Viewer" },
    matches: {},
    ignored: {},
    pending: [
      {
        id: "legacy-pending-item",
        seriesKey: "unmatched-old-video",
        searchTitle: "Unmatched Old Video",
        localStart: null,
        localEnd: null,
        player: "0",
        watchedAt: "2026-09-13T12:04:00.073Z",
        error: "",
      },
    ],
    confirmations: {},
    corrections: [],
    history: [],
  });
  global.iina = {
    console: { error() {} },
    global: {
      onMessage: (name, callback) => (callbacks[name] = callback),
    },
    http: {
      async post(_url, options) {
        if (options.data.query.includes("Viewer")) {
          return { statusCode: 200, data: { data: { Viewer: { id: 1, name: "Viewer" } } } };
        }
        return { statusCode: 200, data: { data: { Page: { media: [] } } } };
      },
    },
    preferences: {
      get: (key) => (key === "state" ? persisted : key === "anilistClientId" ? "123" : ""),
      set: (key, value) => {
        if (key === "state") persisted = value;
        if (key === "runtimeState") snapshots.push(JSON.parse(value));
      },
      sync() {},
    },
    utils: {
      keychainRead: () => "stored-token",
      keychainWrite: () => true,
      open() {},
    },
  };

  const path = require.resolve("../src/global.js");
  delete require.cache[path];
  require(path);
  t.after(() => {
    delete global.iina;
    delete require.cache[path];
  });

  const ep1 = {
    id: "sess-1",
    seriesKey: "sousou no frieren",
    searchTitle: "Sousou no Frieren",
    localStart: 1,
    localEnd: 1,
    range: false,
    special: false,
  };
  const ep2 = {
    id: "sess-2",
    seriesKey: "sousou no frieren",
    searchTitle: "Sousou no Frieren",
    localStart: 2,
    localEnd: 2,
    range: false,
    special: false,
  };

  callbacks["anilist-sync"]({ action: "watched", item: ep1 }, "0");
  callbacks["anilist-sync"]({ action: "watched", item: ep1 }, "0");
  callbacks["anilist-sync"]({ action: "watched", item: ep2 }, "0");
  await new Promise((resolve) => setTimeout(resolve, 30));

  const stored = JSON.parse(persisted);
  assert.deepEqual(
    stored.pending.map((item) => ({ seriesKey: item.seriesKey, localStart: item.localStart, sessionId: item.sessionId })),
    [
      { seriesKey: "unmatched-old-video", localStart: null, sessionId: undefined },
      { seriesKey: "sousou no frieren", localStart: 1, sessionId: "sess-1" },
      { seriesKey: "sousou no frieren", localStart: 2, sessionId: "sess-2" },
    ],
  );
});

test("passive messages do not erase an active sync error", async (t) => {
  const callbacks = {};
  const snapshots = [];
  let persisted = JSON.stringify({
    schema: 1,
    enabled: true,
    account: { id: 1, name: "Viewer" },
    matches: { "sousou no frieren": { mediaId: 154587, title: "Frieren", offset: 0 } },
    ignored: {},
    pending: [],
    confirmations: {},
    corrections: [],
    history: [],
  });
  global.iina = {
    console: { error() {} },
    global: {
      onMessage: (name, callback) => (callbacks[name] = callback),
    },
    http: {
      async post(_url, options) {
        if (options.data.query.includes("Viewer")) {
          return { statusCode: 200, data: { data: { Viewer: { id: 1, name: "Viewer" } } } };
        }
        return { statusCode: 503, reason: "Service Unavailable", data: null, text: "" };
      },
    },
    preferences: {
      get: (key) => (key === "state" ? persisted : key === "anilistClientId" ? "123" : ""),
      set: (key, value) => {
        if (key === "state") persisted = value;
        if (key === "runtimeState") snapshots.push(JSON.parse(value));
      },
      sync() {},
    },
    utils: {
      keychainRead: () => "stored-token",
      keychainWrite: () => true,
      open() {},
    },
  };

  const path = require.resolve("../src/global.js");
  delete require.cache[path];
  require(path);
  t.after(() => {
    delete global.iina;
    delete require.cache[path];
  });

  callbacks["anilist-sync"](
    {
      action: "watched",
      item: {
        id: "sess-err",
        sessionId: "sess-err",
        seriesKey: "sousou no frieren",
        searchTitle: "Sousou no Frieren",
        localStart: 1,
        localEnd: 1,
        range: false,
        special: false,
      },
    },
    "0",
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(snapshots.at(-1).lastError, "Service Unavailable");

  callbacks["anilist-sync"]({ action: "request-state" }, "0");
  callbacks["anilist-sync"]({ action: "request-state" }, "0");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(snapshots.at(-1).lastError, "Service Unavailable");
});
