import { LEDGER_URL, getClientPlatform, normalizeAccessToken } from "./ledgerClient.js";

export async function telegramApi(path, { token, method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`${LEDGER_URL}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Access-Token": normalizeAccessToken(token || ""),
        "X-Client-Platform": getClientPlatform(),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error(`Cannot reach the backend at ${LEDGER_URL}. Check your connection.`);
    err.status = 0;
    throw err;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fallback = res.status === 404
      ? "Telegram routes are not running on the backend yet (HTTP 404). Restart the local backend or deploy the backend update."
      : `Telegram request failed (HTTP ${res.status}).`;
    const err = new Error(data?.error || fallback);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
