// Thin client for the external payment provider's charge API.
async function charge({customerId, amountCents, currency}) {
  const res = await fetch(`${process.env.PROVIDER_URL}/v1/charges`, {
    method: "POST",
    headers: {"Authorization": `Bearer ${process.env.PROVIDER_KEY}`, "Content-Type": "application/json"},
    body: JSON.stringify({customer: customerId, amount: amountCents, currency}),
  });
  if (!res.ok) throw new Error(`provider returned ${res.status}`);
  return res.json();
}

module.exports = {charge};
