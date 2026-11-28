// Quick Web Analytics for gcsegreek.co.uk: cookieless, served via the Worker's /p/ proxy.
// Only route templates (e.g. /app/class, never /app/class/95), counts in bands and simple labels are sent:
// no names, usernames or record ids. Admins (who run the site) are not tracked. localhost is ignored by the tracker.
// Calls made before /p/script.js has loaded are queued and sent once it has.
window.qwa = window.qwa || function () { (window.qwa.q = window.qwa.q || []).push(arguments); };
window.analytics = {
  off: false,
  page(path, props) {
    if (this.off) return;
    window.qwa("pageview", { url: location.origin + path, ...(props ? { props } : {}) });
  },
  event(name, props) {
    if (this.off) return;
    window.qwa(name, props ? { props } : undefined);
  },
  /** A count as a band, so exact class sizes aren't recorded. */
  band(n) { return n <= 1 ? "1" : n <= 5 ? "2–5" : n <= 15 ? "6–15" : n <= 30 ? "16–30" : "31+"; },
};
