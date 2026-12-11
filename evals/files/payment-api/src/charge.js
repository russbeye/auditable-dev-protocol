const provider = require("./provider");
const db = require("./db");

// Charges the customer through the provider, then records the charge.
async function postCharge(req, res) {
  const {customerId, amountCents, currency} = req.body;
  if (!customerId || !Number.isInteger(amountCents) || amountCents <= 0) {
    return res.status(400).json({error: "customerId and a positive integer amountCents are required"});
  }
  try {
    const result = await provider.charge({customerId, amountCents, currency: currency || "usd"});
    const row = await db.one(
      "INSERT INTO charges (customer_id, amount_cents, currency, provider_charge_id, status) VALUES ($1, $2, $3, $4, $5) RETURNING *",
      [customerId, amountCents, currency || "usd", result.id, result.status]
    );
    res.status(201).json(row);
  } catch (err) {
    res.status(502).json({error: "charge failed"});
  }
}

module.exports = {postCharge};
