// Storefront + shared behaviour: menu, search, scroll reveals, product rails,
// product gallery, mobile buy bar, toasts and small form helpers.
(function () {
  "use strict";

  const gnav = document.getElementById("gnav");
  const toggle = gnav && gnav.querySelector(".gnav-toggle");

  function setMenu(open) {
    if (!gnav || !toggle) return;
    gnav.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    document.body.style.overflow = open ? "hidden" : "";
  }
  if (toggle) toggle.addEventListener("click", () => setMenu(!gnav.classList.contains("is-open")));

  // ----- Search panel -----
  const panel = document.getElementById("gsearch");
  const scrim = document.querySelector(".gscrim");
  const openBtn = document.querySelector("[data-search-open]");
  function setSearch(open) {
    if (!panel) return;
    panel.hidden = !open;
    if (scrim) scrim.hidden = !open;
    if (openBtn) openBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      setMenu(false);
      const input = panel.querySelector("input");
      setTimeout(() => input && input.focus(), 30);
    }
  }
  if (openBtn) openBtn.addEventListener("click", () => setSearch(panel.hidden));
  document.querySelectorAll("[data-search-close]").forEach((el) => el.addEventListener("click", () => setSearch(false)));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    setSearch(false);
    setMenu(false);
  });

  // ----- Reveal on scroll -----
  const revealEls = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("in-view");
          io.unobserve(entry.target);
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -5% 0px" }
    );
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add("in-view"));
  }

  // ----- Hero lineup: on phones it scrolls sideways; start on the middle piece -----
  const lineup = document.querySelector(".lineup");
  if (lineup && lineup.scrollWidth > lineup.clientWidth + 4) {
    const mid = lineup.querySelector(".lineup-2");
    if (mid) lineup.scrollLeft = mid.offsetLeft - (lineup.clientWidth - mid.clientWidth) / 2;
  }

  // ----- Product rails -----
  document.querySelectorAll("[data-scroller]").forEach((scroller) => {
    const track = scroller.querySelector(".scroller-track");
    const [prev, next] = scroller.querySelectorAll(".paddle");
    if (!track || !prev || !next) return;
    const update = () => {
      const max = track.scrollWidth - track.clientWidth - 2;
      prev.disabled = track.scrollLeft <= 2;
      next.disabled = track.scrollLeft >= max;
    };
    const step = () => {
      const item = track.querySelector(".scroller-item");
      if (!item) return track.clientWidth * 0.8;
      const w = item.getBoundingClientRect().width + 20;
      return w * Math.max(1, Math.floor(track.clientWidth / w) - 1);
    };
    [prev, next].forEach((btn) =>
      btn.addEventListener("click", () => track.scrollBy({ left: step() * Number(btn.dataset.dir), behavior: "smooth" }))
    );
    track.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    update();
  });

  // ----- Product gallery -----
  const mainImg = document.getElementById("pdp-main");
  const thumbs = document.querySelectorAll(".pdp-thumb");
  thumbs.forEach((btn) =>
    btn.addEventListener("click", () => {
      if (!mainImg || btn.classList.contains("is-active")) return;
      thumbs.forEach((b) => {
        b.classList.toggle("is-active", b === btn);
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      });
      mainImg.classList.add("is-swapping");
      setTimeout(() => {
        const done = () => mainImg.classList.remove("is-swapping");
        mainImg.onload = done;
        mainImg.src = btn.dataset.src;
        setTimeout(done, 600);
      }, 160);
    })
  );

  // ----- Mobile buy bar: appears once the main buttons scroll away -----
  const buy = document.getElementById("pdp-buy");
  const bar = document.getElementById("buybar");
  if (buy && bar) {
    // A plain position check (not IntersectionObserver), so a fast fling or a
    // restored scroll position that jumps straight past the buttons still counts.
    const barBtn = bar.querySelector("button");
    let shown = null;
    let queued = false;
    const update = () => {
      queued = false;
      const show = buy.getBoundingClientRect().bottom < 0;
      if (show === shown) return;
      shown = show;
      bar.classList.toggle("is-visible", show);
      bar.setAttribute("aria-hidden", show ? "false" : "true");
      if (barBtn) barBtn.tabIndex = show ? 0 : -1;
    };
    const queue = () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(update);
      }
    };
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    update();
  }

  // ----- Small helpers -----
  document.querySelectorAll("select[data-autosubmit]").forEach((sel) =>
    sel.addEventListener("change", () => sel.form && sel.form.submit())
  );

  document.querySelectorAll("form[data-confirm]").forEach((form) =>
    form.addEventListener("submit", (e) => {
      if (!window.confirm(form.dataset.confirm)) e.preventDefault();
    })
  );

  const toast = document.querySelector(".toast");
  if (toast) {
    let timer;
    const hide = () => {
      clearTimeout(timer);
      toast.classList.add("is-leaving");
      setTimeout(() => toast.remove(), 450);
    };
    const close = toast.querySelector(".toast-close");
    if (close) close.addEventListener("click", hide);
    timer = setTimeout(hide, toast.classList.contains("toast-error") ? 9000 : 5000);
    toast.addEventListener("mouseenter", () => clearTimeout(timer));
  }

  // ---------- Shop filters: on phones, bring the chosen type into view ----------
  const activeChip = document.querySelector(".chips .chip.is-active");
  if (activeChip) {
    const row = activeChip.parentElement;
    const chip = activeChip.getBoundingClientRect();
    row.scrollLeft += chip.left - row.getBoundingClientRect().left - (row.clientWidth - chip.width) / 2;
  }
})();
