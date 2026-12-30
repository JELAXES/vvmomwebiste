// Razorpay Standard Checkout.
//  - Checkout page (#checkout-form): the customer's name, email, mobile and delivery
//    address are checked here and again on the server BEFORE any payment opens.
//  - Admin overview (#pay-btn[data-order-url]): ₹1 gateway test.
// Flow: create order on our server -> open Razorpay -> verify signature on our server.
(function () {
  "use strict";

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body || {}),
    });
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      /* non-JSON error page */
    }
    return { ok: res.ok, status: res.status, data };
  }

  function pay({ key, order, description, onDone, onError, onCancel }) {
    if (typeof window.Razorpay !== "function") {
      onError("The payment window couldn't load. Check your connection and refresh the page.");
      return;
    }
    const rzp = new window.Razorpay({
      key,
      order_id: order.order_id,
      amount: order.amount,
      currency: order.currency,
      name: "Razzle Dazzle Studios",
      description,
      prefill: order.customer || {},
      theme: { color: "#0071e3" },
      handler: async (response) => {
        const r = await postJson("/api/verify-payment", {
          razorpay_order_id: response.razorpay_order_id,
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_signature: response.razorpay_signature,
        }).catch(() => ({ ok: false, data: {} }));
        if (r.ok && r.data.success) return onDone(r.data);
        onError(
          (r.data.error || "We couldn't confirm the payment.") +
            " If money was taken, contact us with payment ID " + response.razorpay_payment_id + "."
        );
      },
      modal: { ondismiss: onCancel, confirm_close: true },
    });
    rzp.on("payment.failed", (resp) => {
      const e = (resp && resp.error) || {};
      postJson("/api/payment-failed", {
        razorpay_order_id: (e.metadata && e.metadata.order_id) || order.order_id,
        reason: e.description || e.reason || "",
      }).catch(() => {});
      onError("Payment failed: " + (e.description || "please try another method."));
    });
    rzp.open();
  }

  // ---------- Checkout page ----------
  const form = document.getElementById("checkout-form");
  if (form) {
    const btn = document.getElementById("pay-btn");
    const errorBox = document.getElementById("pay-error");
    const label = btn ? btn.innerHTML : "";
    const FIELDS = ["name", "email", "phone", "line1", "line2", "city", "state", "pincode", "note"];

    const setBusy = (busy, text) => {
      if (!btn) return;
      btn.disabled = busy;
      btn.innerHTML = busy ? text : label;
    };
    const showError = (msg) => {
      errorBox.textContent = msg;
      errorBox.hidden = !msg;
      if (msg) errorBox.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    const fieldOf = (name) => form.elements[name] && form.elements[name].closest(".field");
    const setFieldError = (name, msg) => {
      const wrap = fieldOf(name);
      if (!wrap) return;
      wrap.classList.toggle("is-invalid", Boolean(msg));
      const p = wrap.querySelector(".field-error");
      if (p) p.textContent = msg || "";
      form.elements[name].setAttribute("aria-invalid", msg ? "true" : "false");
    };

    function phoneOk(raw) {
      const s = String(raw || "").trim();
      const d = s.replace(/\D/g, "");
      if (s.startsWith("+") && !s.startsWith("+91")) return d.length >= 8 && d.length <= 15;
      let local = d;
      if (local.length === 12 && local.startsWith("91")) local = local.slice(2);
      else if (local.length === 11 && local.startsWith("0")) local = local.slice(1);
      return /^[6-9]\d{9}$/.test(local);
    }

    function validate(v) {
      const e = {};
      if (v.name.trim().length < 2) e.name = "Enter your full name.";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email.trim())) e.email = "Enter a valid email address.";
      if (!phoneOk(v.phone)) e.phone = "Enter a valid 10-digit mobile number.";
      if (v.line1.trim().length < 5) e.line1 = "Enter your house / flat number and street.";
      if (v.city.trim().length < 2) e.city = "Enter your city.";
      if (!v.state) e.state = "Choose your state.";
      if (!/^[1-9]\d{5}$/.test(v.pincode.replace(/\s/g, ""))) e.pincode = "Enter a 6-digit PIN code.";
      return e;
    }

    function applyErrors(errors) {
      ["name", "email", "phone", "line1", "city", "state", "pincode"].forEach((f) => setFieldError(f, errors[f]));
      const first = Object.keys(errors)[0];
      if (first && form.elements[first]) form.elements[first].focus();
    }

    form.addEventListener("input", (e) => {
      const wrap = e.target.closest(".field");
      if (wrap && wrap.classList.contains("is-invalid")) setFieldError(e.target.name, "");
    });
    form.addEventListener("change", (e) => {
      if (e.target.tagName === "SELECT") setFieldError(e.target.name, "");
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      showError("");
      const values = {};
      FIELDS.forEach((f) => (values[f] = form.elements[f] ? form.elements[f].value : ""));
      const errors = validate(values);
      if (Object.keys(errors).length) return applyErrors(errors);

      setBusy(true, "Preparing secure payment…");
      const r = await postJson("/api/create-order", { customer: values }).catch(() => ({ ok: false, data: {} }));
      if (!r.ok || !r.data.order_id) {
        setBusy(false);
        if (r.data.fields) applyErrors(r.data.fields);
        return showError(r.data.error || "Could not start payment. Please try again.");
      }

      pay({
        key: form.dataset.key,
        order: r.data,
        description: "Order " + r.data.order_number,
        onDone: (data) => {
          setBusy(true, "Payment confirmed — one moment…");
          window.location.href = data.redirect || "/order/confirmed";
        },
        onError: (msg) => {
          setBusy(false);
          showError(msg);
        },
        onCancel: () => {
          setBusy(false);
          showError("Payment was cancelled. Your bag and details are saved — you can try again any time.");
        },
      });
    });
  }

  // ---------- Admin ₹1 test ----------
  const testBtn = document.querySelector("#pay-btn[data-order-url]");
  if (testBtn) {
    const errorBox = document.getElementById("pay-error");
    const label = testBtn.innerHTML;
    const show = (msg) => {
      if (!errorBox) return window.alert(msg);
      errorBox.textContent = msg;
      errorBox.hidden = !msg;
    };
    testBtn.addEventListener("click", async () => {
      show("");
      testBtn.disabled = true;
      testBtn.textContent = "Starting…";
      const r = await postJson(testBtn.dataset.orderUrl).catch(() => ({ ok: false, data: {} }));
      const reset = () => {
        testBtn.disabled = false;
        testBtn.innerHTML = label;
      };
      if (!r.ok || !r.data.order_id) {
        reset();
        return show(r.data.error || "Could not start the test payment.");
      }
      pay({
        key: testBtn.dataset.key,
        order: r.data,
        description: testBtn.dataset.description || "Test payment",
        onDone: (data) => (window.location.href = data.redirect || "/admin/orders"),
        onError: (msg) => {
          reset();
          show(msg);
        },
        onCancel: () => {
          reset();
          show("Test payment cancelled.");
        },
      });
    });
  }
})();
