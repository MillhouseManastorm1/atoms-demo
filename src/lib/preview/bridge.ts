/**
 * Runtime Bridge injected into every preview srcDoc (blueprint v4.1 §4.3.3/4).
 *
 * Runs *before* any business script and provides:
 *   - virtual `localStorage` / `sessionStorage` (the iframe has no
 *     `allow-same-origin`, so the real APIs throw SecurityError);
 *   - `console.*` capture and `error` / `unhandledrejection` capture;
 *   - a `ready` / `loaded` handshake so "Preview loaded" means the frame really ran.
 *
 * Every message carries the per-render random `bridgeToken`; the parent refuses
 * anything whose source, origin or token does not match (§4.3.4).
 */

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
