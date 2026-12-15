(function (global) {
  "use strict";

  var STORAGE_KEY = "pyrunner-theme-pref";
  var listeners = [];
  var lastResolved = "";

  function normalizeThemeValue(raw) {
    if (raw == null) return "";
    var val = String(raw).trim().toLowerCase();
    if (val === "dark" || val === "20" || val === "night" || val === "dark-theme" || val === "theme-dark") {
      return "dark";
    }
    if (val === "light" || val === "10" || val === "day" || val === "light-theme" || val === "theme-light") {
      return "light";
    }
    return "";
  }

  function readThemeFromUrl(urlStr) {
    try {
      var url = new URL(urlStr, global.location.origin);
      var keys = ["theme", "fnos-theme-mode", "colorMode", "mode"];
      for (var i = 0; i < keys.length; i++) {
        var found = normalizeThemeValue(url.searchParams.get(keys[i]));
        if (found) return found;
      }
      if (url.hash && url.hash.indexOf("=") !== -1) {
        var hashParams = new URLSearchParams(url.hash.replace(/^#\/?\??/, ""));
        for (var j = 0; j < keys.length; j++) {
          var hFound = normalizeThemeValue(hashParams.get(keys[j]));
          if (hFound) return hFound;
        }
      }
    } catch (e) { /* ignore */ }
    return "";
  }

  function detectHostThemeFromWindow(win) {
    try {
      if (!win) return "";
      if (win.localStorage) {
        var stored = normalizeThemeValue(
          win.localStorage.getItem("fnos-theme-mode") ||
          win.localStorage.getItem("theme-mode") ||
          win.localStorage.getItem("theme")
        );
        if (stored) return stored;
      }
      if (win.document) {
        var docEl = win.document.documentElement;
        if (docEl) {
          var attr = normalizeThemeValue(
            docEl.getAttribute("data-theme") || docEl.getAttribute("theme")
          );
          if (attr) return attr;
          var cls = " " + (docEl.className || "") + " ";
          if (/\s(dark|dark-theme|theme-dark|fnos-dark)\s/i.test(cls)) return "dark";
          if (/\s(light|light-theme|theme-light|fnos-light)\s/i.test(cls)) return "light";
        }
        var body = win.document.body;
        if (body) {
          var bAttr = normalizeThemeValue(body.getAttribute("data-theme"));
          if (bAttr) return bAttr;
          var bCls = " " + (body.className || "") + " ";
          if (/\s(dark|dark-theme|theme-dark|fnos-dark)\s/i.test(bCls)) return "dark";
        }
      }
    } catch (e) { /* cross-origin */ }
    return "";
  }

  function detectSystemTheme() {
    var fromUrl = readThemeFromUrl(global.location.href);
    if (fromUrl) return fromUrl;

    try {
      var cookie = document.cookie
        .split(";")
        .map(function (s) { return s.trim(); })
        .find(function (s) { return s.startsWith("fnos-theme-mode="); });
      if (cookie) {
        var fromCookie = normalizeThemeValue(decodeURIComponent(cookie.split("=")[1] || ""));
        if (fromCookie) return fromCookie;
      }
    } catch (e) { /* ignore */ }

    var wins = [global.parent, global.top];
    for (var i = 0; i < wins.length; i++) {
      if (!wins[i] || wins[i] === global) continue;
      var hostTheme = detectHostThemeFromWindow(wins[i]);
      if (hostTheme) return hostTheme;
    }

    if (global.matchMedia && global.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  }

  function getPref() {
    try {
      var val = global.localStorage.getItem(STORAGE_KEY);
      if (val === "dark" || val === "light" || val === "auto") return val;
    } catch (e) { /* ignore */ }
    return "auto";
  }

  function getResolved() {
    var pref = getPref();
    if (pref === "dark" || pref === "light") return pref;
    return detectSystemTheme();
  }

  function notify(resolved, pref) {
    listeners.forEach(function (fn) {
      try { fn(resolved, pref); } catch (e) { /* ignore */ }
    });
  }

  function applyTheme(forceNotify) {
    var pref = getPref();
    var resolved = pref === "auto" ? detectSystemTheme() : pref;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = pref;
    if (forceNotify || resolved !== lastResolved) {
      lastResolved = resolved;
      notify(resolved, pref);
    }
    return resolved;
  }

  function setPref(pref) {
    if (pref !== "auto" && pref !== "dark" && pref !== "light") pref = "auto";
    try {
      if (pref === "auto") global.localStorage.removeItem(STORAGE_KEY);
      else global.localStorage.setItem(STORAGE_KEY, pref);
    } catch (e) { /* ignore */ }
    return applyTheme(true);
  }

  function toggle() {
    var current = getResolved();
    return setPref(current === "dark" ? "light" : "dark");
  }

  function onChange(fn) {
    if (typeof fn === "function") {
      listeners.push(fn);
    }
  }

  function watchHostAndSystem() {
    if (global.matchMedia) {
      var mq = global.matchMedia("(prefers-color-scheme: dark)");
      var onMqChange = function () {
        if (getPref() === "auto") applyTheme(false);
      };
      if (mq.addEventListener) mq.addEventListener("change", onMqChange);
      else if (mq.addListener) mq.addListener(onMqChange);
    }

    global.addEventListener("storage", function (ev) {
      if (!ev || !ev.key || ev.key === STORAGE_KEY || ev.key === "fnos-theme-mode" || ev.key === "theme") {
        applyTheme(true);
      }
    });

    global.addEventListener("message", function (ev) {
      var data = ev && ev.data;
      if (!data || typeof data !== "object") return;
      var type = String(data.type || data.action || "");
      var raw = data.theme || data.themeMode || data.fnosThemeMode || (data.payload && data.payload.theme);
      if (raw && (/theme|color|appearance/i.test(type) || data.theme || data.fnosThemeMode)) {
        var resolved = normalizeThemeValue(raw);
        if (resolved && getPref() === "auto") {
          document.documentElement.dataset.theme = resolved;
          lastResolved = resolved;
          notify(resolved, "auto");
        }
      }
    });

    // Observe parent document class/data-theme changes when same-origin
    try {
      if (global.parent && global.parent !== global && global.parent.document && global.MutationObserver) {
        var target = global.parent.document.documentElement;
        if (target) {
          var obs = new global.MutationObserver(function () {
            if (getPref() === "auto") applyTheme(false);
          });
          obs.observe(target, { attributes: true, attributeFilter: ["class", "data-theme", "theme"] });
        }
      }
    } catch (e) { /* cross-origin */ }
  }

  applyTheme(false);
  watchHostAndSystem();

  global.pyrunnerTheme = {
    getPref: getPref,
    getResolved: getResolved,
    setPref: setPref,
    toggle: toggle,
    applyTheme: applyTheme,
    onChange: onChange,
  };
})(window);
