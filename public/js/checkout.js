// Razorpay Standard Checkout, driven by #pay-btn (cart page and admin ₹1 test).
// Flow: create order on our server -> open Razorpay modal -> verify signature on our server.
(function () {
  const btn = document.getElementById("pay-btn");
  const errorBox = document.getElementById("pay-error");
  if (!btn) return;

  const label = btn.innerHTML;

  function showError(message) {
    if (!errorBox) return alert(message);
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function setBusy(busy, text) {
    btn.disabled = busy;
    btn.innerHTML = busy ? text || "Please wait…" : label;
  }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body || {}),
    });
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      /* non-JSON error page */
    }
    if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
    return data;
  }

  btn.addEventListener("click", async () => {
    if (errorBox) errorBox.hidden = true;
    if (typeof window.Razorpay !== "function") {
      return showError("The payment window couldn't load. Check your connection and refresh the page.");
    }

    setBusy(true, "Starting checkout…");
    let order;
    try {
      order = await postJson(btn.dataset.orderUrl || "/api/create-order");
      if (!order.order_id) throw new Error("Could not start payment. Please refresh and try again.");
    } catch (err) {
      setBusy(false);
      return showError(err.message);
    }

    const rzp = new window.Razorpay({
      key: btn.dataset.key,
      order_id: order.order_id,
      amount: order.amount,
      currency: order.currency,
      name: "Razzle Dazzle Studios",
      description: btn.dataset.description || "Jewelry order",
      prefill: order.customer || {},
      theme: { color: "#b8860b" },
      handler: async (response) => {
        setBusy(true, "Confirming payment…");
        try {
          await postJson("/api/verify-payment", {
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          });
          window.location.href = btn.dataset.successUrl || "/cart"; // server set a success flash
        } catch (err) {
          setBusy(false);
          showError(
            err.message +
              " If money was debited, contact us with payment ID " +
              response.razorpay_payment_id +
              "."
          );
        }
      },
      modal: {
        ondismiss: () => {
          setBusy(false);
          showError("Payment cancelled. Your cart is still saved — you can try again anytime.");
        },
      },
    });

    rzp.on("payment.failed", (resp) => {
      const e = (resp && resp.error) || {};
      postJson("/api/payment-failed", {
        razorpay_order_id: (e.metadata && e.metadata.order_id) || order.order_id,
        reason: e.description || e.reason || "",
      }).catch(() => {});
      showError("Payment failed: " + (e.description || "please try another method."));
    });

    rzp.open();
  });
})();
