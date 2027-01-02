// REQ: DOC-006 — the releases page. Without JavaScript the newer releases are <details> that open
// on their own, older ones are summaries, and the dots and links work as anchors; with it:
// search, area filters, order, expand all, and #v0.15.0 (or #v0-15-0) opens that release and scrolls to it.
(function () {
  var list = document.getElementById("rm-list");
  var tools = document.querySelector(".rm-tools");
  if (!list || !tools) return;
  var items = Array.prototype.slice.call(list.querySelectorAll(".rm-card"));
  var q = document.getElementById("rm-q");
  var sort = document.getElementById("rm-sort");
  var buttons = Array.prototype.slice.call(document.querySelectorAll("#rm-areas button"));
  var expand = document.getElementById("rm-expand");
  var count = document.getElementById("rm-count");
  var empty = document.getElementById("rm-empty");
  var area = "";
  var text = items.map(function (d) { return (d.textContent + " " + d.getAttribute("data-adrs") + " " + (d.getAttribute("data-issues") || "")).toLowerCase(); });

  function has(d, a) { return (" " + d.getAttribute("data-areas") + " ").indexOf(" " + a + " ") >= 0; }
  function apply() {
    var words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    var shown = 0;
    items.forEach(function (d, i) {
      var ok = (!area || has(d, area)) && words.every(function (w) { return text[i].indexOf(w) >= 0; });
      d.hidden = !ok;
      if (ok) shown++;
    });
    count.textContent = shown === items.length ? items.length + " releases" : "Showing " + shown + " of " + items.length;
    empty.hidden = shown > 0;
    label();
  }
  function label() {
    // Older releases are summaries with nothing to open.
    var shown = items.filter(function (d) { return d.tagName === "DETAILS" && !d.hidden; });
    var closed = !shown.length || shown.some(function (d) { return !d.open; });
    expand.disabled = !shown.length;
    expand.textContent = closed ? "Expand all" : "Collapse all";
  }
  function pick(value) {
    area = value;
    buttons.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-area") === value ? "true" : "false"); });
  }
  function order() {
    var dir = sort.value === "asc" ? 1 : -1;
    items.slice().sort(function (a, b) {
      return dir * (Number(a.getAttribute("data-num")) - Number(b.getAttribute("data-num")));
    }).forEach(function (d) { list.appendChild(d); });
  }
  function openHash() {
    // Only the digits are taken from the address; the id is built from them.
    var m = /^#v(\d{1,3})[.-](\d{1,3})[.-](\d{1,3})$/.exec(location.hash);
    if (!m) return;
    var d = document.getElementById("v" + m[1] + "-" + m[2] + "-" + m[3]);
    if (!d) return;
    if (d.hidden) {
      // A link to a filtered-out release shows everything again.
      q.value = "";
      pick("");
      apply();
    }
    if (d.tagName === "DETAILS") d.open = true;
    d.scrollIntoView({ block: "start" });
    label();
  }

  buttons.forEach(function (b) {
    b.addEventListener("click", function () { pick(b.getAttribute("data-area")); apply(); });
  });
  q.addEventListener("input", apply);
  sort.addEventListener("change", order);
  expand.addEventListener("click", function () {
    var open = expand.textContent === "Expand all";
    items.forEach(function (d) { if (!d.hidden) d.open = open; });
    label();
  });
  items.forEach(function (d) { d.addEventListener("toggle", label); });
  window.addEventListener("hashchange", openHash);
  // A second click on the same dot or link changes no hash, so it is handled here.
  document.addEventListener("click", function (e) {
    var a = e.target.closest ? e.target.closest("a") : null;
    if (a && a.getAttribute("href") === location.hash) setTimeout(openHash, 0);
  });
  tools.hidden = false;
  order();
  apply();
  openHash();
})();
