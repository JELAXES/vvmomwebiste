// Admin helpers: photo shrinking before upload, drag & drop zones, the
// "Add pieces" multi-photo flow, and inline editing in the catalog table.
(function () {
  "use strict";

  const MAX_EDGE = 2000; // px, long edge after shrinking
  const QUALITY = 0.86;

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, url });
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("unreadable"));
      };
      img.src = url;
    });
  }

  /** Shrink big phone photos to a sensible JPEG. Resolves { file, preview, ok }. */
  async function prepare(file) {
    let loaded;
    try {
      loaded = await loadImage(file);
    } catch (e) {
      return { file, preview: "", ok: false };
    }
    const { img, url } = loaded;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    const small = file.size < 900 * 1024 && scale === 1 && /jpe?g|webp/i.test(file.type);
    if (small || file.type === "image/gif") return { file, preview: url, ok: true };
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // transparent PNGs get a white background
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", QUALITY));
    if (!blob || blob.size >= file.size) return { file, preview: url, ok: true };
    const name = (file.name || "photo").replace(/\.[^.]+$/, "") + ".jpg";
    return { file: new File([blob], name, { type: "image/jpeg", lastModified: Date.now() }), preview: url, ok: true };
  }

  const fmtSize = (b) => (b > 1024 * 1024 ? (b / 1024 / 1024).toFixed(1) + " MB" : Math.round(b / 1024) + " KB");
  const canSetFiles = typeof DataTransfer === "function";

  // ---------- Single dropzones (add / edit a piece) ----------
  document.querySelectorAll("[data-dropzone]").forEach((zone) => {
    const input = zone.querySelector('input[type="file"]');
    const preview = zone.querySelector(".dz-preview");
    const form = zone.closest("form");
    if (!input) return;
    ["dragenter", "dragover"].forEach((t) => zone.addEventListener(t, () => zone.classList.add("is-over")));
    ["dragleave", "drop"].forEach((t) => zone.addEventListener(t, () => zone.classList.remove("is-over")));

    input.addEventListener("change", async () => {
      const files = Array.from(input.files || []);
      if (!files.length) {
        zone.classList.remove("has-file");
        return;
      }
      const submit = form && form.querySelector('button[type="submit"]:not([form])');
      if (submit) submit.disabled = true;
      const prepared = await Promise.all(files.map(prepare));
      if (canSetFiles) {
        const dt = new DataTransfer();
        prepared.forEach((p) => dt.items.add(p.file));
        input.files = dt.files;
      }
      if (preview) {
        preview.innerHTML = "";
        prepared.forEach((p) => {
          if (!p.preview) return;
          const img = document.createElement("img");
          img.src = p.preview;
          img.alt = "";
          preview.appendChild(img);
        });
      }
      const main = document.querySelector("[data-main-preview]");
      if (main && input.name === "image" && prepared[0] && prepared[0].preview) main.src = prepared[0].preview;
      zone.classList.add("has-file");
      if (submit) submit.disabled = false;
    });
  });

  // ---------- "+ New type…" pickers ----------
  const typeSelect = document.getElementById("type-select");
  const typeWrap = document.getElementById("type-new-wrap");
  if (typeSelect && typeWrap) {
    const sync = () => {
      const isNew = typeSelect.value === "__new__";
      typeWrap.hidden = !isNew;
      const input = typeWrap.querySelector("input");
      input.required = isNew;
      if (isNew) input.focus();
    };
    typeSelect.addEventListener("change", sync);
    sync();
  }
  const bulkTarget = document.getElementById("bulk-target");
  const bulkNewType = document.getElementById("bulk-new-type");
  if (bulkTarget && bulkNewType) {
    bulkTarget.addEventListener("change", () => {
      bulkNewType.hidden = bulkTarget.value !== "__new__";
      if (!bulkNewType.hidden) bulkNewType.focus();
    });
  }

  // ---------- Catalog: selection + inline editing ----------
  const catalog = document.getElementById("catalog-form");
  if (catalog) {
    const rows = Array.from(catalog.querySelectorAll("tr[data-row]"));
    const checkAll = document.getElementById("check-all");
    const selCount = catalog.querySelector("[data-selected-count]");
    const needsSel = catalog.querySelectorAll("[data-needs-selection]");
    const savebar = document.getElementById("savebar");
    const dirtyCount = catalog.querySelector("[data-dirty-count]");
    const saveBtn = catalog.querySelector("[data-save]");

    const updateSelection = () => {
      const n = catalog.querySelectorAll(".row-check:checked").length;
      if (selCount) selCount.textContent = n;
      needsSel.forEach((b) => (b.disabled = n === 0));
    };
    if (checkAll) {
      checkAll.addEventListener("change", () => {
        catalog.querySelectorAll(".row-check").forEach((c) => (c.checked = checkAll.checked));
        updateSelection();
      });
    }
    catalog.addEventListener("change", (e) => {
      if (e.target.classList.contains("row-check")) updateSelection();
    });
    updateSelection();

    const editable = (row) => Array.from(row.querySelectorAll("[data-orig]"));
    const isDirty = (row) => {
      const touched = row.querySelector("[data-touched]");
      return editable(row).some((el) => el.value !== el.dataset.orig) || (touched && !touched.disabled);
    };
    const refresh = () => {
      let n = 0;
      rows.forEach((row) => {
        const d = isDirty(row);
        row.classList.toggle("is-dirty", d);
        if (d) n++;
      });
      if (dirtyCount) dirtyCount.textContent = n;
      if (savebar) savebar.classList.toggle("is-visible", n > 0);
      return n;
    };

    catalog.addEventListener("input", (e) => {
      const el = e.target;
      if (!el.dataset || el.dataset.orig === undefined) return;
      if (el.dataset.placeholder === "1") {
        // Typing in a placeholder price confirms it, even if the number ends up the same.
        const touched = el.closest("td").querySelector("[data-touched]");
        if (touched) {
          touched.disabled = false;
          touched.value = "1";
        }
      }
      refresh();
    });
    catalog.addEventListener("change", refresh);

    // Enter inside an inline field = save (never the other bulk buttons).
    catalog.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches(".inline-input")) {
        e.preventDefault();
        if (refresh()) catalog.requestSubmit ? catalog.requestSubmit(saveBtn) : saveBtn.click();
      }
    });

    const discard = catalog.querySelector("[data-discard]");
    if (discard) {
      discard.addEventListener("click", () => {
        rows.forEach((row) => {
          editable(row).forEach((el) => (el.value = el.dataset.orig));
          const t = row.querySelector("[data-touched]");
          if (t) t.disabled = true;
        });
        refresh();
      });
    }

    let submitting = false;
    catalog.addEventListener("submit", (e) => {
      const submitter = e.submitter;
      const isSave = !submitter || !submitter.getAttribute("formaction");
      const dirty = rows.filter(isDirty);
      if (!isSave && dirty.length) {
        e.preventDefault();
        window.alert("You have unsaved changes. Save or discard them first.");
        return;
      }
      // Only send what's needed: edited rows for Save, nothing inline for bulk actions.
      rows.forEach((row) => {
        const keep = isSave && dirty.includes(row);
        row.querySelectorAll("[data-orig], [data-touched]").forEach((el) => {
          if (!keep) el.disabled = true;
        });
      });
      submitting = true;
    });

    const newType = document.getElementById("bulk-new-type");
    const moveBtn = document.getElementById("bulk-move");
    if (newType && moveBtn) {
      newType.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (!moveBtn.disabled) moveBtn.click();
      });
    }

    // Coming back with the browser's Back button: start fresh (no stale disabled fields).
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) window.location.reload();
    });

    window.addEventListener("beforeunload", (e) => {
      if (!submitting && rows.some(isDirty)) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  // ---------- Add pieces (several photos at once) ----------
  const bulkForm = document.getElementById("bulk-form");
  if (bulkForm) {
    const LIMIT = 30;
    const drop = document.getElementById("bulk-drop");
    const pick = document.getElementById("bulk-files");
    const more = document.getElementById("more-files");
    const area = document.getElementById("bulk-area");
    const grid = document.getElementById("bulk-grid");
    const tpl = document.getElementById("bulk-card-tpl");
    const status = document.getElementById("bulk-status");
    const errorBox = document.getElementById("bulk-error");
    const publish = document.getElementById("bulk-publish");
    const progress = document.getElementById("bulk-progress");
    const items = []; // { id, file, card }
    let seq = 0;
    let preparing = 0;

    const count = () => items.length;
    const setStatus = () => {
      const n = count();
      status.textContent = preparing
        ? `Preparing ${preparing} photo${preparing === 1 ? "" : "s"}…`
        : `${n} photo${n === 1 ? "" : "s"} ready`;
      publish.textContent = n > 1 ? `Publish ${n} pieces` : "Publish to shop";
      publish.disabled = preparing > 0 || n === 0;
      area.hidden = n === 0 && preparing === 0;
      drop.hidden = n > 0 || preparing > 0;
    };
    const showError = (msg) => {
      errorBox.textContent = msg || "";
      errorBox.hidden = !msg;
    };

    function addCard(prepared) {
      const id = "p" + ++seq;
      const node = tpl.content.firstElementChild.cloneNode(true);
      node.dataset.id = id;
      const img = node.querySelector("img");
      img.src = prepared.preview;
      node.querySelector(".size").textContent = fmtSize(prepared.file.size);
      node.querySelectorAll("[data-f]").forEach((el) => {
        el.id = `${id}-${el.dataset.f}`;
        const label = el.parentElement.querySelector("label");
        if (label) label.htmlFor = el.id;
      });
      const allType = document.getElementById("all-type").value;
      if (allType) node.querySelector('[data-f="category"]').value = allType;
      node.querySelector(".bulk-remove").addEventListener("click", () => {
        const i = items.findIndex((it) => it.id === id);
        if (i > -1) items.splice(i, 1);
        node.remove();
        setStatus();
      });
      node.addEventListener("input", (e) => {
        const f = e.target.closest(".field");
        if (f) f.classList.remove("is-invalid");
        node.classList.remove("has-error");
      });
      grid.appendChild(node);
      items.push({ id, file: prepared.file, card: node });
    }

    async function addFiles(fileList) {
      showError("");
      let files = Array.from(fileList || []).filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|avif|heic|heif)$/i.test(f.name));
      const room = LIMIT - count() - preparing;
      if (files.length > room) {
        showError(`You can add up to ${LIMIT} photos at a time — the first ${Math.max(room, 0)} were kept.`);
        files = files.slice(0, Math.max(room, 0));
      }
      if (!files.length) return setStatus();
      preparing += files.length;
      setStatus();
      const firstNew = grid.children.length;
      for (const file of files) {
        const p = await prepare(file);
        preparing--;
        if (!p.ok) {
          showError(`“${file.name}” couldn't be read. Please use a JPG or PNG photo (iPhone: Settings › Camera › Formats › Most Compatible).`);
        } else {
          addCard(p);
        }
        setStatus();
      }
      const first = grid.children[firstNew] && grid.children[firstNew].querySelector('[data-f="name"]');
      if (first) first.focus();
    }

    pick.addEventListener("change", () => {
      addFiles(pick.files);
      pick.value = "";
    });
    more.addEventListener("change", () => {
      addFiles(more.files);
      more.value = "";
    });
    ["dragenter", "dragover"].forEach((t) =>
      drop.addEventListener(t, (e) => {
        e.preventDefault();
        drop.classList.add("is-over");
      })
    );
    ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("is-over")));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      addFiles(e.dataTransfer && e.dataTransfer.files);
    });
    // Photos dropped anywhere on the page are added (never opened by the browser).
    document.addEventListener("dragover", (e) => e.preventDefault());
    document.addEventListener("drop", (e) => {
      if (e.target.closest("#bulk-drop")) return;
      e.preventDefault();
      addFiles(e.dataTransfer && e.dataTransfer.files);
    });

    document.getElementById("apply-all").addEventListener("click", () => {
      const type = document.getElementById("all-type").value;
      const color = document.getElementById("all-color").value.trim();
      const price = document.getElementById("all-price").value.trim();
      items.forEach(({ card }) => {
        if (type) card.querySelector('[data-f="category"]').value = type;
        if (color) card.querySelector('[data-f="color"]').value = color;
        if (price) card.querySelector('[data-f="price"]').value = price;
      });
    });

    const val = (card, f) => card.querySelector(`[data-f="${f}"]`).value.trim();
    const priceOk = (s) => Number(String(s).replace(/[^0-9.]/g, "")) > 0;

    function markRowErrors(card, errs) {
      ["name", "price"].forEach((f) => {
        const field = card.querySelector(`[data-f="${f}"]`).closest(".field");
        field.classList.toggle("is-invalid", Boolean(errs[f]));
      });
      card.classList.toggle("has-error", Object.keys(errs).length > 0);
    }

    bulkForm.addEventListener("submit", (e) => {
      e.preventDefault();
      showError("");
      if (!items.length) return;
      // Validate in on-screen order.
      const ordered = Array.from(grid.children).map((card) => items.find((it) => it.card === card)).filter(Boolean);
      let firstBad = null;
      ordered.forEach(({ card }) => {
        const errs = {};
        if (!val(card, "name")) errs.name = true;
        if (!priceOk(val(card, "price"))) errs.price = true;
        markRowErrors(card, errs);
        if (!firstBad && Object.keys(errs).length) firstBad = card;
      });
      if (firstBad) {
        showError("Every piece needs a name and a price.");
        firstBad.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }

      const fd = new FormData();
      ordered.forEach(({ file, card }, i) => {
        fd.append("images", file, file.name);
        ["name", "category", "color", "price", "description"].forEach((f) => fd.append(`rows[${i}][${f}]`, val(card, f)));
      });

      const xhr = new XMLHttpRequest();
      xhr.open("POST", bulkForm.action);
      xhr.setRequestHeader("Accept", "application/json");
      progress.hidden = false;
      publish.disabled = true;
      publish.textContent = "Uploading…";
      const bar = progress.querySelector("span");
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) bar.style.width = Math.round((ev.loaded / ev.total) * 100) + "%";
      };
      const fail = (msg) => {
        progress.hidden = true;
        bar.style.width = "0";
        setStatus();
        showError(msg);
      };
      xhr.onload = () => {
        let data = {};
        try {
          data = JSON.parse(xhr.responseText);
        } catch (err) {
          /* ignore */
        }
        if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
          publish.textContent = "Done ✓";
          window.location.href = data.redirect || "/admin/products";
          return;
        }
        if (data.rows) {
          Object.entries(data.rows).forEach(([i, errs]) => ordered[i] && markRowErrors(ordered[i].card, errs));
        }
        fail(data.error || "Upload failed. Please try again.");
      };
      xhr.onerror = () => fail("Upload failed — check your internet connection and try again.");
      xhr.send(fd);
    });

    setStatus();
  }
})();
