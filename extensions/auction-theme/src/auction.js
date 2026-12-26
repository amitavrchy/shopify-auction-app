/* Card Auctions storefront script. The countdown is for display: the server decides when a lot ends.
   The theme build writes one file per block; each file turns on only the features that block needs. */
var CA_PANEL = 1;
var CA_LIVE = 1;
var CA_CARDS = 1;
var CA_BADGES = 1;
var CA_ONCE = 1;
(function () {
  "use strict";
  // Combined WooCommerce builds load this file once. Shopify blocks each ship a
  // different feature set, so they must boot independently.
  if (CA_ONCE) {
    if (window.CardAuctions) return;
    window.CardAuctions = true;
  }

  function boot() {
  var node = document.querySelector("[data-ca-config]");
  if (!node) return null;
  var config = JSON.parse(node.textContent);
  if (!config.engine) return null;
  var T = config.text;
  var PUBLIC = config.engine + "/public/" + config.shop;
  var lots = new Map(); // id -> newest state
  var listeners = new Map(); // id -> functions
  var clock = 0; // server time minus this device's time

  var part = function (root, name) { return root.querySelector('[data-ca="' + name + '"]'); };
  var fill = function (text, values) {
    return text.replace(/\[(\w+)\]/g, function (all, key) { return key in values ? values[key] : all; });
  };
  var moneyFormat = new Intl.NumberFormat(config.locale || "en", { style: "currency", currency: config.currency });
  var digits = moneyFormat.resolvedOptions().maximumFractionDigits;
  /* The shopper's own currency, when the store sells in it and the shop allows it. Bids stay in the shop's currency. */
  var own = null;
  function convert(on) {
    var c = window.Shopify && window.Shopify.currency;
    if (!on || own || !c || !(c.rate > 0) || c.active === config.currency) return;
    var format = new Intl.NumberFormat(config.locale || "en", { style: "currency", currency: c.active });
    own = { code: c.active, rate: Number(c.rate), format: format, digits: format.resolvedOptions().maximumFractionDigits };
  }
  var money = function (minor) {
    var text = moneyFormat.format(minor / Math.pow(10, digits));
    if (!own) return text;
    // Rounded up, so that typing the amount shown is always enough.
    var unit = Math.pow(10, own.digits);
    return text + " (\u2248 " + own.format.format(Math.ceil(minor / Math.pow(10, digits) * own.rate * unit - 1e-6) / unit) + ")";
  };

  /* Changes the text node itself, so the observer below is not woken every second. */
  function write(element, text) {
    if (element.textContent === text) return;
    if (element.childNodes.length === 1 && element.firstChild.nodeType === 3) element.firstChild.data = text;
    else element.textContent = text;
  }

  /* "1,250.50" and "1250,50" both work. Returns minor units of the shop's currency, or null. */
  function readAmount(text) {
    text = text.replace(/[^\d.,]/g, "");
    if (/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(text)) text = text.replace(/,/g, "");
    else if (/^\d{1,3}(\.\d{3})+,\d*$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
    else text = text.replace(",", ".");
    var match = /^(\d+)(?:\.(\d*))?$/.exec(text);
    var places = own ? own.digits : digits;
    if (!match || (match[2] || "").length > places) return null;
    var minor = Number(match[1] + (match[2] || "").padEnd(places, "0"));
    return own ? Math.floor(minor / Math.pow(10, places) / own.rate * Math.pow(10, digits) + 1e-6) : minor;
  }

  function left(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
    if (d) return d + "d " + h + "h";
    if (h) return h + "h " + m + "m";
    return m + "m " + String(s % 60).padStart(2, "0") + "s";
  }
  var now = function () { return Date.now() + clock; };
  var until = function (lot) { return Date.parse(lot.status === "SCHEDULED" ? lot.startsAt : lot.endsAt) - now(); };
  var isOpen = function (lot) { return lot.status === "SCHEDULED" || lot.status === "LIVE"; };

  /* The same words as the auction pages use. */
  var priceWord = function (lot) {
    if (lot.status === "ENDED") return T.final;
    return { SEALED: T.sealed_from, OFFER: T.offers_from, FALLING: T.price_now }[lot.format] || (lot.bidCount ? T.current : T.starting);
  };

  function receive(lot) {
    var old = lots.get(lot.id);
    if (old && old.version > lot.version) return;
    clock = Date.parse(lot.serverTime) - Date.now();
    lots.set(lot.id, lot);
    if (lot.nextDropAt && lot.status === "LIVE" && !(old && old.nextDropAt === lot.nextDropAt)) {
      // Spread out a little, so not every viewer asks at the same moment.
      setTimeout(function () { if (!document.hidden) load("/lots?ids=" + lot.id).catch(function () {}); },
        Math.min(Date.parse(lot.nextDropAt) - now() + 200 + Math.random() * 1300, 2147483647));
    }
    (listeners.get(lot.id) || []).forEach(function (run) { run(lot, old); });
  }
  function watch(id, run) {
    listeners.set(id, (listeners.get(id) || []).concat(run));
    if (lots.has(id)) run(lots.get(id));
    connectSoon();
  }
  async function getJson(url) {
    var response = await fetch(url);
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }
  async function load(query) {
    var answer = await getJson(PUBLIC + query), found = answer.lots;
    convert(answer.convert);
    found.forEach(receive);
    return found;
  }

  /* One live connection for every lot on the page; none while the tab is in the background. */
  var source, connecting;
  function connectSoon() {
    clearTimeout(connecting);
    connecting = setTimeout(connect, 50);
  }
  function connect() {
    if (source) source.close();
    source = null;
    var ids = openIds();
    if (!ids.length || document.hidden) return;
    source = new EventSource(config.engine + "/sse/" + config.shop + "/lots?ids=" + ids.join(","));
    source.addEventListener("lot", function (event) { receive(JSON.parse(event.data)); });
  }
  function openIds() {
    return Array.from(listeners.keys()).filter(function (id) { var lot = lots.get(id); return !lot || isOpen(lot); }).slice(0, 50);
  }
  document.addEventListener("visibilitychange", connectSoon);
  /* If the live connection is refused, ask every 10 seconds instead. */
  setInterval(function () {
    var ids = openIds();
    if (!ids.length || document.hidden || (source && source.readyState === 1)) return;
    load("/lots?ids=" + ids.join(",")).catch(function () {});
    if (!source || source.readyState === 2) connect();
  }, 10000);

  var ticks = [];
  setInterval(function () { ticks.forEach(function (run) { run(); }); }, 1000);

  async function post(path, body) {
    var response = await fetch("/apps/auction/" + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return response.json();
  }

  var startPanel, startAgain, startCard, startLive, addBadges;
  if (CA_PANEL) {
  startPanel = function (panel) {
    if (panel.getAttribute("data-ca-ready")) return;
    panel.setAttribute("data-ca-ready", "");
    var p = function (name) { return part(panel, name); };
    var lot, you = null, closingAsked = false, buyArmed = false, extendedTimer;

    function set(name, text) { write(p(name), text); }
    function show(name, on) { p(name).hidden = !on; }
    function fail(result) {
      var code = result && result.error;
      if (code === "LOGIN_REQUIRED") { location.href = p("login").href; return; }
      var message = T[code] || T.OTHER;
      set("error", fill(message, {
        amount: money((result && (result.minNextBid || result.yourMax)) || 0), seconds: (result && result.retryAfterSec) || 1,
      }));
      show("error", true);
    }

    function tick() {
      if (!lot) return;
      var ms = until(lot);
      if (!isOpen(lot)) return;
      if (ms > 0) { closingAsked = false; set("time", left(ms)); }
      else {
        set("time", T.closing);
        if (!closingAsked) {
          closingAsked = true;
          setTimeout(function () { load("/lots?ids=" + lot.id).catch(function () {}); }, 2000);
        }
      }
      panel.querySelector(".ca-time").toggleAttribute("data-soon", lot.status === "LIVE" && ms < 60000);
    }

    function draw(next, old) {
      lot = next;
      var live = lot.status === "LIVE", over = !isOpen(lot);
      var sold = lot.outcome === "SOLD" || lot.outcome === "BOUGHT_NOW";
      var falling = lot.format === "FALLING", offer = lot.format === "OFFER", secret = offer || lot.format === "SEALED";
      panel.hidden = false;
      set("price-label", sold ? T.final : over ? T.ended_price : priceWord(lot));
      set("max-label", (offer ? T.your_offer : secret ? T.your_sealed : T.your_max) + " (" + (own ? own.code : config.currency) + ")");
      if (secret) {
        set("place", offer ? T.send_offer : T.place);
        set("explain", offer ? T.offer_explain : T.sealed_explain);
      }
      p("amount").hidden = falling;
      set("facts", falling && live ? (lot.nextDropAt ? T.falling_explain : T.falling_lowest) : "");
      set("price", money(lot.currentPrice));
      set("time-label", over ? (lot.status === "CANCELLED" ? T.cancelled : sold ? T.ended : T.not_sold) : live ? T.ends : T.opens);
      if (over) set("time", "");
      set("bids", falling ? "" : fill(offer ? T.offers_count : lot.bidCount === 1 ? T.bids_one : T.bids_other, { count: lot.bidCount }));
      set("reserve", live && lot.reserveSet ? (lot.reserveMet ? T.reserve_met : T.reserve_not_met) : "");
      set("min", fill(T.min, { amount: money(lot.minNextBid) }));
      if (!buyArmed && buyPrice()) set("buy", fill(T.buy_now, { amount: money(buyPrice()) }));
      show("buy", live && !!buyPrice());
      show("form", live && config.customer);
      show("login", live && !config.customer);
      show("watch-row", !over && config.customer);
      drawYou();
      if (live && old && Date.parse(lot.endsAt) > Date.parse(old.endsAt)) {
        set("extended", T.extended);
        clearTimeout(extendedTimer);
        extendedTimer = setTimeout(function () { set("extended", ""); }, 10000);
      }
      tick();
      if (!old || old.bidCount !== lot.bidCount || old.status !== lot.status) refresh();
    }

    function buyPrice() { return lot.format === "FALLING" ? lot.currentPrice : lot.buyNowPrice; }

    function drawYou() {
      if (!you || !lot) return;
      var text = "", tone = "good";
      if (!isOpen(lot)) text = you.won ? T.won : "";
      else if (you.maxAmount !== null && (lot.format === "SEALED" || lot.format === "OFFER")) text = fill(lot.format === "OFFER" ? T.offer_in : T.sealed_in, { amount: money(you.maxAmount) });
      else if (you.maxAmount !== null && you.leading) text = fill(T.leading, { amount: money(you.maxAmount) });
      else if (you.maxAmount !== null) { text = fill(T.outbid, { amount: money(you.maxAmount) }); tone = "bad"; }
      else if (you.blocked) { text = T.BLOCKED; tone = "bad"; }
      set("status", text);
      p("status").dataset.tone = tone;
      show("status", !!text);
      show("pay", !isOpen(lot) && you.won);
      show("terms", !you.termsAccepted);
      if (you.termsText) set("terms-text", you.termsText);
      set("watch", you.watching ? T.watching : T.watch);
      p("watch").setAttribute("aria-pressed", String(!!you.watching));
    }

    /* What changed for this customer, and the newest bids. At most one request at a time. */
    var busy = false, again = false;
    async function refresh() {
      if (busy) { again = true; return; }
      busy = true;
      try {
        var both = await Promise.all([
          getJson(PUBLIC + "/lots/" + lot.id),
          config.customer ? getJson("/apps/auction/you?id=" + lot.id) : null,
        ]);
        var list = p("bids-list");
        list.replaceChildren.apply(list, both[0].recentBids.map(function (bid) {
          var row = document.createElement("li");
          [bid.handle, money(bid.amount), new Date(bid.at).toLocaleString(config.locale, { dateStyle: "short", timeStyle: "short" })]
            .forEach(function (text) { row.appendChild(document.createElement("span")).textContent = text; });
          return row;
        }));
        show("history", both[0].recentBids.length > 0);
        if (both[1] && both[1].ok) { you = both[1]; drawYou(); }
      } catch (error) { /* the next change tries again */ }
      busy = false;
      if (again) { again = false; setTimeout(refresh, 500); }
    }

    async function send(path, body, button) {
      show("error", false);
      if (you && !you.termsAccepted && !p("accept").checked) { fail({ error: "TERMS_REQUIRED" }); p("accept").focus(); return false; }
      button.disabled = true;
      try {
        if (you && !you.termsAccepted) {
          var accepted = await post("terms", {});
          if (!accepted.ok) { fail(accepted); return false; }
          you.termsAccepted = true;
        }
        body.auctionId = lot.id;
        body.idempotencyKey = crypto.randomUUID();
        var result;
        try { result = await post(path, body); }
        catch (error) { result = await post(path, body); } // same key: a bid that did arrive is not placed twice
        if (result.error === "TERMS_REQUIRED") { you = Object.assign({}, you, { termsAccepted: false, termsText: result.termsText }); drawYou(); }
        if (!result.ok) fail(result);
        else {
          you = Object.assign({}, you, { leading: result.you.leading, maxAmount: result.you.maxAmount, won: result.state.status === "ENDED" && result.you.leading });
        }
        if (result.state) receive(result.state);
        drawYou();
        return result.ok;
      } catch (error) {
        fail();
        return false;
      } finally {
        button.disabled = false;
      }
    }

    p("max").addEventListener("input", function () {
      var amount = own && readAmount(p("max").value);
      set("own", amount ? fill(T.own_currency, { amount: moneyFormat.format(amount / Math.pow(10, digits)) }) : "");
    });
    p("form").addEventListener("submit", async function (event) {
      event.preventDefault();
      var amount = readAmount(p("max").value);
      if (amount === null) { fail({ error: "AMOUNT" }); p("max").focus(); return; }
      if (await send("bid", { maxAmount: amount }, p("place"))) { p("max").value = ""; set("own", ""); }
    });
    var agreed; // the price on the button when it was first pressed
    p("buy").addEventListener("click", async function () {
      if (!buyArmed) {
        buyArmed = true;
        agreed = buyPrice();
        set("buy", fill(T.buy_confirm, { amount: money(agreed) }));
        setTimeout(function () { buyArmed = false; if (buyPrice()) set("buy", fill(T.buy_now, { amount: money(buyPrice()) })); }, 6000);
        return;
      }
      buyArmed = false;
      if (lot.format === "FALLING") await send("bid", { maxAmount: agreed }, p("buy"));
      else await send("buy-now", {}, p("buy"));
    });
    p("watch").addEventListener("click", async function () {
      var result = await post("watch", { auctionId: lot.id, on: !(you && you.watching) }).catch(function () { return {}; });
      if (result.ok) { you = Object.assign({}, you, { watching: result.watching }); drawYou(); }
    });

    ticks.push(tick);
    load("/lots?handles=" + encodeURIComponent(panel.dataset.handle)).then(function (found) {
      var first = found[0];
      // Long after the end, or when nobody bought it, this is a normal product page again.
      var sold = first && (first.outcome === "SOLD" || first.outcome === "BOUGHT_NOW");
      if (!first || (!isOpen(first) && (!sold || now() - Date.parse(first.endsAt) > 7 * 86400000))) {
        panel.hidden = !(window.Shopify && window.Shopify.designMode);
        return;
      }
      watch(first.id, draw);
    }).catch(function () {
      panel.removeAttribute("data-ca-ready");
      setTimeout(function () { startAgain(panel); }, 5000);
    });
  };
  var retried = 0;
  startAgain = function (panel) { if (retried++ < 5) startPanel(panel); };
  }

  /* Cards on the auction pages, My bids and the "Live auctions" block. */
  if (CA_CARDS || CA_LIVE) {
  startCard = function (card, id) {
    if (card.getAttribute("data-ca-ready")) return;
    card.setAttribute("data-ca-ready", "");
    function draw() {
      var lot = lots.get(id), price = part(card, "price"), time = part(card, "time");
      if (!lot) return;
      if (price) write(price, lot.status === "ENDED" && lot.outcome !== "SOLD" && lot.outcome !== "BOUGHT_NOW" ? T.not_sold : priceWord(lot) + " " + money(lot.currentPrice));
      if (time) write(time, isOpen(lot) ? (until(lot) > 0 ? (lot.status === "LIVE" ? T.ends : T.opens) + " " + left(until(lot)) : T.closing) : T.ended);
    }
    ticks.push(draw);
    watch(id, draw);
  };
  }
  if (CA_LIVE) {
  startLive = async function (root) {
    if (root.getAttribute("data-ca-ready")) return;
    root.setAttribute("data-ca-ready", "");
    var found = (await load("/live")).slice(0, Number(root.dataset.limit) || 8);
    var grid = part(root, "grid");
    grid.style.minHeight = "";
    part(root, "empty").hidden = found.length > 0;
    found.forEach(function (lot) {
      var item = document.createElement("li"), link = item.appendChild(document.createElement("a"));
      link.href = "/products/" + encodeURIComponent(lot.productHandle);
      if (lot.imageUrl) {
        var image = link.appendChild(document.createElement("img"));
        image.src = lot.imageUrl; image.alt = ""; image.loading = "lazy";
      }
      link.appendChild(document.createElement("strong")).textContent = lot.title;
      ["price", "time"].forEach(function (name) { link.appendChild(document.createElement("span")).dataset.ca = name; });
      grid.appendChild(item);
      startCard(item, lot.id);
    });
  };
  }

  /* One badge per product card, on whatever page the theme shows it. */
  if (CA_BADGES) {
  var byHandle = new Map(); // handle -> lot ID, or null when it is not in an auction
  addBadges = async function () {
    var links = new Map();
    document.querySelectorAll('a[href*="/products/"]').forEach(function (link) {
      if (link.closest("[data-ca-lot],[data-ca-live],[data-ca-badged],header,footer,nav")) return;
      var match = /\/products\/([^/?#]+)/.exec(link.getAttribute("href"));
      if (!match || !link.textContent.trim()) return;
      var handle = decodeURIComponent(match[1]);
      if (!links.has(handle)) links.set(handle, []);
      links.get(handle).push(link);
    });
    var fresh = Array.from(links.keys()).filter(function (h) { return !byHandle.has(h); });
    fresh.forEach(function (h) { byHandle.set(h, null); });
    for (var i = 0; i < fresh.length; i += 50) {
      var found = await load("/lots?handles=" + fresh.slice(i, i + 50).map(encodeURIComponent).join(","));
      found.filter(isOpen).forEach(function (lot) { byHandle.set(lot.productHandle, lot.id); });
    }
    links.forEach(function (all, handle) {
      var id = byHandle.get(handle);
      if (id) all.forEach(function (link) {
          var card = link.closest("li,article,.card,.product-card,.grid__item") || link.parentElement;
          if (card.hasAttribute("data-ca-badged")) return;
          card.setAttribute("data-ca-badged", "");
          var badge = document.createElement("span");
          badge.className = "ca-badge";
          link.after(badge);
          var draw = function () {
            var l = lots.get(id);
            write(badge, !isOpen(l) ? T.ended : priceWord(l) + " " + money(l.currentPrice) + " \u00b7 " +
              (until(l) > 0 ? (l.status === "LIVE" ? T.ends : T.opens) + " " + left(until(l)) : T.closing));
          };
          ticks.push(draw);
          watch(id, draw);
      });
    });
  };
  }

  return { startPanel: startPanel, startAgain: startAgain, startCard: startCard, startLive: startLive, addBadges: addBadges, load: load };
  }

  var api = boot();
  if (!api) return;

  function start() {
    if (CA_PANEL) document.querySelectorAll("[data-ca-panel]").forEach(api.startPanel);
    if (CA_CARDS) {
      document.querySelectorAll("[data-ca-lot]").forEach(function (card) { api.startCard(card, card.dataset.caLot); });
      if (!api.cardsLoaded) {
        api.cardsLoaded = true;
        var cards = Array.from(document.querySelectorAll("[data-ca-lot]"), function (card) { return card.dataset.caLot; });
        for (var i = 0; i < cards.length; i += 50) api.load("/lots?ids=" + cards.slice(i, i + 50).join(",")).catch(function () {});
      }
    }
    if (CA_LIVE) document.querySelectorAll("[data-ca-live]").forEach(function (root) { api.startLive(root).catch(function () {}); });
    if (CA_BADGES && document.querySelector("[data-ca-embed][data-badges]") && !api.observing) {
      api.observing = true;
      var add = function () { api.addBadges().catch(function () {}); };
      add();
      // Themes add products while filtering and scrolling.
      var waiting;
      new MutationObserver(function () { clearTimeout(waiting); waiting = setTimeout(add, 400); }).observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
