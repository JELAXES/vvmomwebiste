(function () {
  // Sticky header solid background after scroll
  const header = document.querySelector(".site-header");
  const onScroll = () => {
    if (!header) return;
    if (window.scrollY > 40) header.classList.add("is-solid");
    else header.classList.remove("is-solid");
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Mobile nav toggle
  const toggle = document.querySelector(".nav-toggle");
  const nav = document.querySelector(".main-nav");
  if (toggle && nav) {
    toggle.addEventListener("click", () => {
      nav.classList.toggle("is-open");
      toggle.textContent = nav.classList.contains("is-open") ? "✕" : "☰";
    });
    nav.querySelectorAll("a").forEach((a) =>
      a.addEventListener("click", () => {
        nav.classList.remove("is-open");
        toggle.textContent = "☰";
      })
    );
  }

  // Scroll-reveal via IntersectionObserver
  const revealEls = document.querySelectorAll(".reveal, .reveal-scale, .stagger");
  if ("IntersectionObserver" in window && revealEls.length) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("in-view");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.15, rootMargin: "0px 0px -40px 0px" }
    );
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add("in-view"));
  }

  // Stagger index assignment
  document.querySelectorAll(".stagger").forEach((group) => {
    Array.from(group.children).forEach((child, i) => child.style.setProperty("--i", i));
  });

  // Hero slideshow
  const slides = document.querySelectorAll(".hero-slide");
  const dots = document.querySelectorAll(".hero-dot");
  if (slides.length > 1) {
    let idx = 0;
    setInterval(() => {
      slides[idx].classList.remove("is-active");
      dots[idx] && dots[idx].classList.remove("is-active");
      idx = (idx + 1) % slides.length;
      slides[idx].classList.add("is-active");
      dots[idx] && dots[idx].classList.add("is-active");
    }, 5200);
    dots.forEach((dot, i) =>
      dot.addEventListener("click", () => {
        slides[idx].classList.remove("is-active");
        dots[idx].classList.remove("is-active");
        idx = i;
        slides[idx].classList.add("is-active");
        dots[idx].classList.add("is-active");
      })
    );
  }

  // Flash message auto-dismiss
  const alertEl = document.querySelector(".alert");
  if (alertEl) {
    setTimeout(() => {
      alertEl.style.transition = "opacity 0.6s, transform 0.6s";
      alertEl.style.opacity = "0";
      alertEl.style.transform = "translateY(-8px)";
    }, 4500);
  }
})();
