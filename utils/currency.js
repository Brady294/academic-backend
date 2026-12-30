const axios = require("axios");

const BASE_URL = "https://open.er-api.com/v6/latest/USD";
const CACHE_DURATION_MS = 60 * 60 * 1000;

let cachedRates = null;
let cacheExpiresAt = 0;

async function getExchangeRates() {
  const now = Date.now();

  if (cachedRates && now < cacheExpiresAt) {
    return cachedRates;
  }

  const response = await axios.get(BASE_URL, {
    timeout: 10000,
    headers: {
      Accept: "application/json",
    },
  });

  const data = response.data;

  if (
    !data ||
    data.result !== "success" ||
    data.base_code !== "USD" ||
    !data.rates ||
    typeof data.rates !== "object"
  ) {
    throw new Error("Currency exchange service returned invalid data.");
  }

  cachedRates = data.rates;
  cacheExpiresAt = now + CACHE_DURATION_MS;

  return cachedRates;
}

async function convertFromUSD(amount, targetCurrency) {
  const numericAmount = Number(amount);

  if (!Number.isFinite(numericAmount) || numericAmount < 0) {
    throw new Error("Amount must be a valid non-negative number.");
  }

  const currency = String(targetCurrency || "USD")
    .trim()
    .toUpperCase();

  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("A valid three-letter currency code is required.");
  }

  if (currency === "USD") {
    return numericAmount;
  }

  const rates = await getExchangeRates();
  const rate = Number(rates[currency]);

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(
      `Exchange rate for ${currency} is unavailable.`
    );
  }

  return numericAmount * rate;
}

module.exports = {
  convertFromUSD,
};