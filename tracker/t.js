// Tracking snippet. Edit this file, then run `npm run build:tracker` to regenerate t.min.js.
(() => {
  var script = document.currentScript;
  var key = script && script.getAttribute("data-project");
  if (!key) return;
  var endpoint = new URL(script.src).origin + "/ingest";
  var STORAGE_KEY = "_av";

  function randomId() {
    var bytes = crypto.getRandomValues(new Uint8Array(16));
    var out = "";
    for (var i = 0; i < 16; i++) out += (bytes[i] + 256).toString(16).slice(1);
    return out;
  }

  // A random ID kept in localStorage. If storage is blocked, the ID lasts for this page load only.
  var visitor;
  try {
    visitor = localStorage.getItem(STORAGE_KEY);
    if (!visitor) {
      visitor = randomId();
      localStorage.setItem(STORAGE_KEY, visitor);
    }
  } catch (e) {}
  visitor = visitor || randomId();

  var timezone;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch (e) {}

  var referrer = document.referrer;
  var lastPath;

  // Visible time on the current page: the URL it belongs to, when its page visit
  // was sent, when it last became visible (0 while hidden), and time not yet sent.
  var pageUrl;
  var pageAt;
  var shownAt;
  var visibleMs = 0;

  function send(type, name, props, seconds) {
    var body = JSON.stringify({
      key: key,
      type: type,
      visitor: visitor,
      name: name,
      props: props,
      url: seconds ? pageUrl : location.href,
      referrer: referrer,
      timezone: timezone,
      seconds: seconds,
      elapsed: seconds && Math.round((Date.now() - pageAt) / 1000),
    });
    // text/plain keeps this a "simple" request, so no CORS preflight is needed.
    if (!(navigator.sendBeacon && navigator.sendBeacon(endpoint, body))) {
      fetch(endpoint, { method: "POST", body: body, keepalive: true }).catch(() => {});
    }
  }

  // Sends the visible time gathered since the last send, in whole seconds.
  function flush() {
    var now = Date.now();
    if (shownAt) {
      visibleMs += now - shownAt;
      shownAt = now;
    }
    var seconds = Math.floor(visibleMs / 1000);
    if (seconds > 0) {
      visibleMs -= seconds * 1000;
      send("engagement", undefined, undefined, seconds);
    }
  }

  function pageview() {
    if (lastPath === location.pathname) return;
    if (pageUrl) flush();
    lastPath = location.pathname;
    send("pageview");
    referrer = pageUrl = location.href;
    pageAt = Date.now();
    visibleMs = 0;
    shownAt = document.hidden ? 0 : pageAt;
  }

  // Time counts only while the page is in the foreground. It is sent when the page
  // is hidden or closed, which is the last moment a page can reliably send anything.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      flush();
      shownAt = 0;
    } else {
      shownAt = Date.now();
    }
  });
  addEventListener("pagehide", flush);

  // Single-page apps change the URL without loading a page.
  var pushState = history.pushState;
  history.pushState = function () {
    pushState.apply(this, arguments);
    pageview();
  };
  addEventListener("popstate", pageview);

  window.analytics = {
    track: (name, props) => {
      send("custom", name, props);
    },
  };

  pageview();
})();
