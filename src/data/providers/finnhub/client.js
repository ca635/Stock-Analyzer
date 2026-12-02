export async function fetchFinnhubCompanyData(ticker) {
  const response = await fetch(`/api/analyze?ticker=${encodeURIComponent(ticker)}`);
  if (!response.ok) throw new Error("Finnhub backend request failed.");
  return response.json();
}
