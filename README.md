# Individual Stock Analyzer

Research-support dashboard for analyzing one public stock at a time with live API data.

## Run

Open `index.html` through a local web server. For example:

```powershell
.\start-app.ps1
```

Then visit `http://127.0.0.1:5173`.

## API Keys

Copy `.env.example` to `.env` and paste your keys there:

```text
FINNHUB_API_KEY=your_finnhub_key_here
ALPHA_VANTAGE_API_KEY=your_alpha_vantage_key_here
```

The local server reads these keys from `.env`. They are never exposed in frontend code.
