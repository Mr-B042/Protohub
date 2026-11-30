/*
 * Protohub live price block (Bright, 30 Nov 2026).
 *
 * On a landing page, next to the order form embed:
 *   <iframe id="protohub-price-block" src="https://<protohub>/#/price-block/embed?product=<id>&currency=NGN&package_set=Default"></iframe>
 *   <script src="https://<protohub>/protohub-price-block.js"></script>
 *
 * - grows the price block's frame to its content;
 * - when a package is tapped, scrolls to the order form and picks that
 *   package in it (the form only accepts a package it can sell).
 *
 * Settings on this <script> tag (defaults work): data-iframe (the price
 * block's id), data-form (the order form iframe's id), data-target (the
 * element to scroll to, e.g. the "order" section).
 *
 * It only listens to ITS OWN frame. It never sends "ordo-resize":
 * protohub-embed.js resizes the order form on that message.
 */
(function () {
  var me = document.currentScript;
  var blockId = (me && me.getAttribute("data-iframe")) || "protohub-price-block";
  var formId = (me && me.getAttribute("data-form")) || "ordo-order-embed";
  var targetId = (me && me.getAttribute("data-target")) || "order";
  var block = document.getElementById(blockId);
  if (!block) return;

  window.addEventListener("message", function (e) {
    if (!e.data || e.source !== block.contentWindow) return;
    if (e.data.type === "protohub-price-block-resize") {
      var h = Math.max(120, Math.min(4000, Number(e.data.height || 0) + 8));
      block.setAttribute("height", String(h));
      block.style.height = h + "px";
      return;
    }
    if (e.data.type === "protohub-price-pick" && e.data.packageId) {
      var form = document.getElementById(formId);
      var target = document.getElementById(targetId) || form;
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: "smooth", block: "start" });
      if (form && form.contentWindow) {
        try { form.contentWindow.postMessage({ type: "protohub-select-package", packageId: String(e.data.packageId) }, "*"); } catch (_) {}
      }
    }
  });
})();
