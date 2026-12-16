/**
 * Runtime Bridge injected into every preview srcDoc (blueprint v4.1 §4.3.3/4).
 *
 * Runs *before* any business script and provides:
 *   - virtual `localStorage` / `sessionStorage` (the iframe has no
 *     `allow-same-origin`, so the real APIs throw SecurityError);
 *   - `window.atomsDb`, the sandboxed data SDK (tier 1, T1-D2) — the one channel
 *     generated code may use to reach the project database;
 *   - `console.*` capture and `error` / `unhandledrejection` capture;
 *   - a `ready` / `loaded` handshake so "Preview loaded" means the frame really ran.
 *
 * Every message carries the per-render random `bridgeToken`; the parent refuses
 * anything whose source, origin or token does not match (§4.3.4).
 *
 * The frame stays at `connect-src 'none'` with no `allow-same-origin` (T1-D1):
 * the SDK is a `postMessage` pipe, never a network client.
 */

/** T1-D2: how long the sandbox waits for a `db.response` before it rejects. */
export const DB_REQUEST_TIMEOUT_MS = 10_000;

/** T1-D2: the four operations of the injected data SDK. */
export type AtomsDbOp = 'list' | 'create' | 'update' | 'remove';

/**
 * The wire contract the injected SDK posts, and the contract the parent
 * (`PreviewPane` / `PublicAppView`) answers. `bridge-guard` validates the
 * request side; the reply is validated by the frame itself (source + token).
 *
 * Replies: `{ ok: true, data }` where `data` is the array for `list`, the stored
 * record (always carrying `id`) for `create` / `update`, and the server's
 * confirmation for `remove`; or `{ ok: false, error: { code, message } }`.
 */
export type AtomsDbRequest = {
  type: 'db.request';
  token: string;
  projectId: string;
  requestId: string;
  op: AtomsDbOp;
  collection: string;
  id?: string;
  data?: Record<string, unknown>;
  limit?: number;
};

export type AtomsDbResponse =
  | {
      type: 'db.response';
      token: string;
      projectId: string;
      requestId: string;
      ok: true;
      data: unknown;
    }
  | {
      type: 'db.response';
      token: string;
      projectId: string;
      requestId: string;
      ok: false;
      error: { code: string; message: string };
    };

export type BridgeStorageSeed = {
  /** `atoms_preview_storage:<projectId>` values restored by the parent. */
  local: Record<string, string>;
  session: Record<string, string>;
};

export type BridgeConfig = {
  token: string;
  projectId: string;
  storageSeed: BridgeStorageSeed;
};

function jsonLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function buildBridgeScript(config: BridgeConfig): string {
  return `(function () {
  "use strict";
  var TOKEN = ${jsonLiteral(config.token)};
  var PROJECT_ID = ${jsonLiteral(config.projectId)};
  var SEED = ${jsonLiteral(config.storageSeed)};

  function post(message) {
    try {
      var payload = { token: TOKEN, projectId: PROJECT_ID };
      for (var key in message) {
        if (Object.prototype.hasOwnProperty.call(message, key)) payload[key] = message[key];
      }
      parent.postMessage(payload, "*");
    } catch (err) {
      /* parent window is gone: nothing to report to */
    }
  }

  function serialize(value) {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.name + ": " + value.message;
    try {
      return JSON.stringify(value);
    } catch (err) {
      return String(value);
    }
  }

  function makeStorage(kind, seed) {
    var map = new Map();
    Object.keys(seed || {}).forEach(function (key) {
      map.set(key, String(seed[key]));
    });
    var api = {
      getItem: function (key) {
        key = String(key);
        return map.has(key) ? map.get(key) : null;
      },
      setItem: function (key, value) {
        key = String(key);
        var next = String(value);
        map.set(key, next);
        post({ type: "storage", kind: kind, op: "set", key: key, value: next });
      },
      removeItem: function (key) {
        key = String(key);
        map["delete"](key);
        post({ type: "storage", kind: kind, op: "remove", key: key });
      },
      clear: function () {
        map.clear();
        post({ type: "storage", kind: kind, op: "clear" });
      },
      key: function (index) {
        var keys = Array.from(map.keys());
        return index >= 0 && index < keys.length ? keys[index] : null;
      }
    };
    Object.defineProperty(api, "length", {
      get: function () {
        return map.size;
      }
    });
    return api;
  }

  function installStorage(kind) {
    var seed = kind === "localStorage" ? SEED.local : SEED.session;
    var api = makeStorage(kind, seed);
    try {
      Object.defineProperty(window, kind, {
        value: api,
        configurable: true,
        writable: false
      });
    } catch (err) {
      try {
        window[kind] = api;
      } catch (err2) {
        post({
          type: "console",
          level: "warn",
          args: ["runtime bridge: could not install virtual " + kind]
        });
      }
    }
  }

  installStorage("localStorage");
  installStorage("sessionStorage");

  // --- window.atomsDb: sandboxed data SDK (tier 1, T1-D2) -------------------
  // The frame has no allow-same-origin and its CSP keeps connect-src 'none', so
  // generated code can neither fetch the host API nor open a socket. Every read
  // and write is therefore one db.request post that the parent validates
  // (source + null origin + Zod + token) and answers with db.response. A request
  // nobody answers is rejected after DB_TIMEOUT_MS so an app can never hang.
  var DB_TIMEOUT_MS = ${DB_REQUEST_TIMEOUT_MS};
  var COLLECTION_RE = /^[a-z0-9_-]{1,40}$/;
  var ID_MAX = 120;
  var LIMIT_MAX = 100;
  var FORBIDDEN_KEYS = ["__proto__", "constructor", "prototype"];
  var dbSeq = 0;
  var dbPending = new Map();

  function dbError(code, message) {
    var error = new Error(message);
    error.name = "AtomsDbError";
    error.code = code;
    return error;
  }

  function dbReject(code, message) {
    return Promise.reject(dbError(code, message));
  }

  function goodCollection(collection) {
    return typeof collection === "string" && COLLECTION_RE.test(collection);
  }

  function goodId(id) {
    return typeof id === "string" && id.length > 0 && id.length <= ID_MAX;
  }

  // The SDK checks its own arguments too, so a mistake surfaces immediately as a
  // rejection instead of becoming a silent 10s timeout. It is a courtesy to the
  // app author, not a security control: the parent validates every message
  // again from scratch, because generated code can post anything it likes.
  function goodData(data) {
    if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
    for (var i = 0; i < FORBIDDEN_KEYS.length; i += 1) {
      if (Object.prototype.hasOwnProperty.call(data, FORBIDDEN_KEYS[i])) return false;
    }
    return true;
  }

  function normaliseLimit(limit) {
    if (typeof limit !== "number" || !isFinite(limit)) return undefined;
    var value = Math.floor(limit);
    if (value < 1) return undefined;
    return value > LIMIT_MAX ? LIMIT_MAX : value;
  }

  function dbSend(op, fields) {
    dbSeq += 1;
    var requestId = "r" + dbSeq + "-" + Math.random().toString(36).slice(2, 10);
    return new Promise(function (resolve, reject) {
      var message = { type: "db.request", requestId: requestId, op: op };
      for (var key in fields) {
        if (Object.prototype.hasOwnProperty.call(fields, key) && fields[key] !== undefined) {
          message[key] = fields[key];
        }
      }
      var timer = setTimeout(function () {
        if (!dbPending.has(requestId)) return;
        dbPending["delete"](requestId);
        reject(
          dbError(
            "DB_TIMEOUT",
            "atomsDb." + op + " got no answer from the workspace within " + DB_TIMEOUT_MS + "ms"
          )
        );
      }, DB_TIMEOUT_MS);
      dbPending.set(requestId, { resolve: resolve, reject: reject, timer: timer });
      try {
        post(message);
      } catch (err) {
        // DataCloneError and friends: the payload never left the frame, so fail
        // now rather than waiting out the timeout.
        clearTimeout(timer);
        dbPending["delete"](requestId);
        reject(dbError("DB_INVALID_ARGS", "atomsDb." + op + " payload is not cloneable"));
      }
    });
  }

  function settleDbResponse(data) {
    var pending = dbPending.get(data.requestId);
    // Already answered, or given up on: a late reply must not resurrect it.
    if (!pending) return;
    dbPending["delete"](data.requestId);
    clearTimeout(pending.timer);
    if (data.ok === true) {
      pending.resolve(data.data);
      return;
    }
    var detail = data.error && typeof data.error === "object" ? data.error : {};
    pending.reject(
      dbError(
        typeof detail.code === "string" && detail.code ? detail.code : "DB_ERROR",
        typeof detail.message === "string" && detail.message
          ? detail.message
          : "atomsDb request was refused"
      )
    );
  }

  var atomsDb = {
    list: function (collection, options) {
      if (!goodCollection(collection)) {
        return dbReject("DB_INVALID_ARGS", "atomsDb.list needs a collection name like \\"todos\\" (lowercase letters, digits, underscore or dash)");
      }
      var limit = normaliseLimit(options && options.limit);
      return dbSend("list", { collection: collection, limit: limit });
    },
    create: function (collection, data) {
      if (!goodCollection(collection)) {
        return dbReject("DB_INVALID_ARGS", "atomsDb.create needs a collection name like \\"todos\\" (lowercase letters, digits, underscore or dash)");
      }
      if (!goodData(data)) {
        return dbReject("DB_INVALID_ARGS", "atomsDb.create needs a plain object of fields");
      }
      return dbSend("create", { collection: collection, data: data });
    },
    update: function (collection, id, data) {
      if (!goodCollection(collection)) {
        return dbReject("DB_INVALID_ARGS", "atomsDb.update needs a collection name like \\"todos\\" (lowercase letters, digits, underscore or dash)");
      }
      if (!goodId(id)) return dbReject("DB_INVALID_ARGS", "atomsDb.update needs the record id");
      if (!goodData(data)) {
        return dbReject("DB_INVALID_ARGS", "atomsDb.update needs a plain object of fields");
      }
      return dbSend("update", { collection: collection, id: id, data: data });
    },
    remove: function (collection, id) {
      if (!goodCollection(collection)) {
        return dbReject("DB_INVALID_ARGS", "atomsDb.remove needs a collection name like \\"todos\\" (lowercase letters, digits, underscore or dash)");
      }
      if (!goodId(id)) return dbReject("DB_INVALID_ARGS", "atomsDb.remove needs the record id");
      return dbSend("remove", { collection: collection, id: id });
    }
  };

  try {
    Object.defineProperty(window, "atomsDb", {
      value: atomsDb,
      configurable: true,
      writable: false
    });
  } catch (err) {
    try {
      window.atomsDb = atomsDb;
    } catch (err2) {
      post({
        type: "console",
        level: "warn",
        args: ["runtime bridge: could not install window.atomsDb"]
      });
    }
  }

  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      try {
        post({
          type: "console",
          level: level,
          args: Array.prototype.map.call(arguments, serialize)
        });
      } catch (err) {
        /* never let capture break the app */
      }
      if (typeof original === "function") return original.apply(console, arguments);
    };
  });

  window.addEventListener("error", function (event) {
    post({
      type: "error",
      message: event.message || "Script error",
      source: String(event.filename || ""),
      line: event.lineno || 0,
      column: event.colno || 0,
      stack: event.error && event.error.stack ? String(event.error.stack) : ""
    });
  });

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    post({
      type: "unhandledrejection",
      message:
        reason && reason.message ? String(reason.message) : serialize(reason),
      stack: reason && reason.stack ? String(reason.stack) : ""
    });
  });

  function announceReady() {
    post({ type: "ready", href: String(location.href) });
  }

  // --- Select Element mode (blueprint v4.1 §2 P1.5, downgraded to a chip) ----
  // Hover highlights, click captures a DOM summary and posts it to the parent;
  // the parent turns the summary into a closable chip above the composer. The
  // iframe never draws its own overlay outside its own document, and no
  // coordinates are exchanged.
  var pick = { on: false, hovered: null, saved: null };

  function restoreHighlight() {
    if (pick.hovered && pick.saved) {
      try {
        var el = pick.hovered;
        if (pick.saved.outline) el.style.outline = pick.saved.outline;
        else el.style.removeProperty("outline");
        if (pick.saved.offset) el.style.outlineOffset = pick.saved.offset;
        else el.style.removeProperty("outline-offset");
        // Leave no trace: an empty style="" would travel inside the captured
        // outerHTML and the model would be told about a highlight it must keep.
        if (el.getAttribute("style") === "") el.removeAttribute("style");
      } catch (err) {
        /* the node went away: nothing to restore */
      }
    }
    pick.hovered = null;
    pick.saved = null;
  }

  function highlight(el) {
    if (pick.hovered === el) return;
    restoreHighlight();
    if (!el) return;
    pick.hovered = el;
    pick.saved = { outline: el.style.outline || "", offset: el.style.outlineOffset || "" };
    try {
      el.style.outline = "2px solid #4F6BFF";
      el.style.outlineOffset = "-2px";
    } catch (err) {
      /* read-only node */
    }
  }

  function selectorFor(el) {
    var parts = [];
    var node = el;
    var depth = 0;
    while (node && node.nodeType === 1 && node !== document.documentElement && depth < 6) {
      depth += 1;
      var part = node.tagName.toLowerCase();
      if (node.id) {
        parts.unshift(part + "#" + node.id);
        break;
      }
      var parent = node.parentElement;
      if (parent) {
        var sameTag = 0;
        var index = 0;
        for (var i = 0; i < parent.children.length; i += 1) {
          var child = parent.children[i];
          if (child.tagName === node.tagName) {
            sameTag += 1;
            if (child === node) index = sameTag;
          }
        }
        if (sameTag > 1) part += ":nth-of-type(" + index + ")";
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    var selector = parts.join(" > ");
    return selector.length > 300 ? selector.slice(selector.length - 300) : selector;
  }

  function summarise(el) {
    var text = "";
    try {
      text = (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 300);
    } catch (err) {
      text = "";
    }
    var html = "";
    try {
      html = el.outerHTML || "";
    } catch (err) {
      html = "";
    }
    return {
      selector: selectorFor(el),
      tagName: el.tagName ? el.tagName.toLowerCase() : "unknown",
      textContent: text,
      outerHTML: html.slice(0, 2000)
    };
  }

  function setPick(on) {
    if (pick.on === on) return;
    pick.on = on;
    restoreHighlight();
    if (on) {
      document.documentElement.style.cursor = "crosshair";
    } else {
      document.documentElement.style.cursor = "";
    }
    post({ type: "selection-mode", enabled: on });
  }

  document.addEventListener(
    "mouseover",
    function (event) {
      if (!pick.on) return;
      var target = event.target;
      if (!target || target.nodeType !== 1) return;
      if (target === document.documentElement || target === document.body) return;
      highlight(target);
    },
    true
  );

  document.addEventListener(
    "click",
    function (event) {
      if (!pick.on) return;
      var target = event.target;
      if (!target || target.nodeType !== 1) return;
      event.preventDefault();
      event.stopPropagation();
      // Drop the hover highlight first: the captured outerHTML must be the
      // author's markup, not this overlay's outline.
      restoreHighlight();
      var summary = summarise(target);
      setPick(false);
      post({
        type: "selection",
        selector: summary.selector,
        tagName: summary.tagName,
        textContent: summary.textContent,
        outerHTML: summary.outerHTML
      });
    },
    true
  );

  document.addEventListener(
    "keydown",
    function (event) {
      if (pick.on && (event.key === "Escape" || event.keyCode === 27)) {
        event.preventDefault();
        setPick(false);
      }
    },
    true
  );

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (event.source !== parent) return;
    if (data.token !== TOKEN) return;
    if (data.type === "db.response") {
      settleDbResponse(data);
      return;
    }
    if (data.type !== "atoms.select") return;
    setPick(data.enabled === true);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", announceReady);
  } else {
    announceReady();
  }

  window.addEventListener("load", function () {
    post({ type: "loaded" });
  });
})();`;
}
