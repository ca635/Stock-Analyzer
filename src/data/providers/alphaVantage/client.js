export async function fetchAlphaVantageCompanyData(ticker) {
  const response = await fetch(`/api/analyze?ticker=${encodeURIComponent(ticker)}`);
  if (!response.ok) throw new Error("Alpha Vantage backend request failed.");
  return response.json();
}
