# Gold H1 Sweep Alerts

Cloudflare Worker for BiQuote `XAUUSD` 1-hour candles. It sends Discord alerts for completed-candle sweeps with a 20-candle chart, plus text-only early warnings while the current H1 candle forms.

## Signal rule

Only closed candles are used for confirmed alerts. C1 is the prior candle and C2 is the latest completed candle:

- Bearish: `C2.high > C1.high && C2.close < C1.high`
- Bullish: `C2.low < C1.low && C2.close > C1.low`

C2's open is not part of the condition. A candle/direction is recorded in KV after successful delivery. Data comes from BiQuote, so prices can differ from other chart providers.

The Worker checks every minute. Keep that schedule so the early warning checkpoints and confirmed close alerts are checked promptly; the candle timeframe is still one hour.

## Early warnings

While an H1 candle is forming, text-only warnings can be sent at:

- **50% (30 minutes):** “sweep possible”
- **75% (45 minutes):** “sweep still holding”

If the sweep appears after its checkpoint, the Worker can send it during that stage's remaining window (50% stage through 75%; 75% stage through 90%). Each stage and direction is sent once per candle. These warnings are not included in recaps.

## Create the GitHub repository

Use this repository name: **`ltf-wick-sweep-alerts-1h`**. Upload the files in this folder to the repository root. Keep `src/index.js` inside the `src` folder.

## Cloudflare setup

1. In Cloudflare, create a **new KV namespace** for this H1 Worker. Do not reuse the 15-minute Worker's namespace. Copy the namespace ID and replace `REPLACE_WITH_YOUR_NEW_KV_NAMESPACE_ID` in `wrangler.jsonc`.
2. Connect the GitHub repository `ltf-wick-sweep-alerts-1h` to **Workers & Pages**. Use `npx wrangler deploy` as the deploy command; the build command can be blank. The config names the Worker `ltf-wick-sweep-alerts-1h`.
3. In the Worker settings, add these as **secrets**:
   - `DISCORD_WEBHOOK_URL`: the Discord channel webhook URL for these alerts.
   - `RUN_TOKEN`: a long, private random token used to authorize manual endpoints.
4. Deploy. Open the Worker URL with `/health`. Confirm it reports `XAUUSD`, timeframe `H1`, `webhookConfigured: true`, and `kvConfigured: true`.

The cron is configured as `* * * * *` (once each minute, UTC). It runs the H1 scan, recap checks, and early-warning checks.

## Check the deployment

- `GET /health`: verify the service, H1 timeframe, schedule, and both configuration flags.
- `GET /live`: inspect the current forming H1 candle and live sweep conditions. It does not post to Discord.
- `POST /test`: sends sample bullish and bearish H1 charts. It does not touch scan state.
- `POST /test-pre`: sends two sample early-warning messages.
- `POST /run`: performs a live scan and may send a real alert if the latest closed H1 candle qualifies.

The three POST endpoints require `Authorization: Bearer <RUN_TOKEN>`. Example PowerShell calls (replace the URL and token):

```powershell
$worker = "https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev"
$headers = @{ Authorization = "Bearer YOUR_RUN_TOKEN" }
Invoke-RestMethod "$worker/health"
Invoke-RestMethod "$worker/live"
Invoke-RestMethod -Method Post -Uri "$worker/test" -Headers $headers
```

Use `/test` first to confirm Discord delivery. `/run` checks live market data and is not a sample.
