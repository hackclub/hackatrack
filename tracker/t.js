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

  function send(type, name, props) {
    var body = JSON.stringify({
      key: key,
      type: type,
      visitor: visitor,
      name: name,
      props: props,
      url: location.href,
      referrer: referrer,
      timezone: timezone,
    });
    // text/plain keeps this a "simple" request, so no CORS preflight is needed.
    if (!(navigator.sendBeacon && navigator.sendBeacon(endpoint, body))) {
      fetch(endpoint, { method: "POST", body: body, keepalive: true }).catch(() => {});
    }
  }

  function pageview() {
    if (lastPath === location.pathname) return;
    lastPath = location.pathname;
    send("pageview");
    referrer = location.href;
  }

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
