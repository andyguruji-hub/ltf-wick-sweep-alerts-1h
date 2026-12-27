
const SYMBOLS = ["XAUUSD"];

const TIMEFRAMES = [
  { name: "H1", interval: "1h", duration: 60 * 60 * 1000 }
];

const API = "https://biquote.io/api";
const QUICKCHART_API = "https://quickchart.io/chart";
const CHART_CANDLES = 20;
const CRON = "* * * * *";
const STATE_TTL_SECONDS = 60 * 24 * 60 * 60;
const RECAP_TTL_SECONDS = 35 * 24 * 60 * 60;

// Early warnings while C2 is still forming (text only, no chart).
// A stage can still send until the next one starts; the 75% stage until 90% of the candle.
const PRE_STAGES = [
  { pct: 50, endPct: 75 },
  { pct: 75, endPct: 90 }
];

export default {
  async scheduled(_controller, env, _ctx) {
    // Awaited directly: a run may wait up to 60 seconds for the 50% / 75% checkpoint.
    try {
      await scanGold(env);
    } catch (error) {
      console.error("Scheduled sweep scan failed:", error);
    }
    await sendDueRecaps(env);
    try {
      await runPreAlerts(env);
    } catch (error) {
      console.error("Early warning check failed:", error);
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "Gold H1 Sweep Alerts",
        symbols: SYMBOLS,
        timeframe: "H1",
        source: "BiQuote",
        schedule: CRON,
        recapTime: "Daily Tue-Sat + weekly Saturday at 03:30 IST US standard / 02:30 IST US daylight time; no Sunday recap",
        chartCandles: CHART_CANDLES,
        webhookConfigured: Boolean(env.DISCORD_WEBHOOK_URL),
        kvConfigured: Boolean(env.ALERTS),
        earlyWarnings: ["50%", "75%", "close"],
        endpoints: ["GET /live", "POST /run", "POST /test", "POST /test-pre"]
      });
    }

    // Read-only look at the forming candle (no Discord message). Use it to check the data feed.
    if (request.method === "GET" && url.pathname === "/live") {
      try {
        const tf = TIMEFRAMES[0];
        const bars = await getAllBars("XAUUSD", tf.interval, 10);
        const state = splitLive(bars);
        if (!state) {
          return Response.json({
            ok: false,
            error: "No forming candle found in the data feed",
            lastBar: bars[bars.length - 1] || null
          });
        }
        const elapsed = Date.now() - new Date(state.live.openTime).getTime();
        return Response.json({
          ok: true,
          symbol: "XAUUSD",
          timeframe: tf.name,
          c1: state.c1,
          forming: state.live,
          elapsed: formatElapsed(elapsed),
          elapsedPercent: Math.round(elapsed * 100 / tf.duration),
          sweepsRightNow: detectSweep(state.c1, state.live)
        });
      } catch (error) {
        return Response.json({ ok: false, error: String(error?.message || error) }, { status: 502 });
      }
    }

    if (request.method === "POST" && ["/run", "/test", "/test-pre"].includes(url.pathname)) {
      if (!authorized(request, env)) return new Response("Unauthorized", { status: 401 });
      try {
        if (url.pathname === "/test-pre") {
          const duration = TIMEFRAMES[0].duration;
          await sendText(env, preAlertText("XAUUSD", "H1", "BEARISH", PRE_STAGES[0], { high: 3642.5, low: 3633.0 }, { close: 3641.2 }, 30 * 60 * 1000, duration, true));
          await sendText(env, preAlertText("XAUUSD", "H1", "BULLISH", PRE_STAGES[1], { high: 3642.5, low: 3633.0 }, { close: 3634.4 }, 45 * 60 * 1000, duration, true));
          return Response.json({ ok: true, message: "Two sample early warnings sent. They are not live alerts." });
        }
        if (url.pathname === "/test") {
          await sendTestCharts(env);
          return Response.json({ ok: true, message: "Bullish and bearish sample H1 charts sent. They are not live alerts." });
        }
        return Response.json(await scanGold(env));
      } catch (error) {
        return Response.json({ ok: false, error: String(error?.message || error) }, { status: 502 });
      }
    }

    return new Response("Gold H1 sweep worker. GET /health; POST /run or /test with Bearer RUN_TOKEN.", {
      status: request.method === "GET" ? 404 : 405,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }
};

function authorized(request, env) {
  return Boolean(env.RUN_TOKEN) && request.headers.get("authorization") === `Bearer ${env.RUN_TOKEN}`;
}

async function sendTestCharts(env) {
  if (!env.DISCORD_WEBHOOK_URL) throw new Error("Discord webhook secret is not configured");
  const duration = 60 * 60 * 1000;
  const end = Math.floor(Date.now() / duration) * duration;
  const bars = [];
  for (let i = 0; i < CHART_CANDLES; i++) {
    const open = 3900 + i * 0.5;
    const close = open + (i % 2 === 0 ? 1.2 : -0.8);
    bars.push({
      openTime: new Date(end - (CHART_CANDLES - i) * duration).toISOString(),
      open,
      high: Math.max(open, close) + 1.5,
      low: Math.min(open, close) - 1.5,
      close
    });
  }

  const c1 = { ...bars[18], high: 3912, low: 3895 };
  bars[18] = c1;
  const bullishC2 = { ...bars[19], open: 3894, high: 3900, low: 3890, close: 3898 };
  const bearishC2 = { ...bars[19], open: 3910, high: 3915, low: 3900, close: 3905 };
  const examples = [
    { direction: "BULLISH", c2: bullishC2 },
    { direction: "BEARISH", c2: bearishC2 }
  ];
  const images = await Promise.all(examples.map(({ direction, c2 }) =>
    generateChart("XAUUSD", "H1", direction, c1, c2, [...bars.slice(0, 19), c2])
  ));
  const form = new FormData();
  form.append("payload_json", JSON.stringify({
    username: "Gold H1 Sweeps",
    content: "🧪 **TEST ALERT**\nSample bullish and bearish sweeps are shown below. These are not live alerts."
  }));
  examples.forEach((example, index) => form.append(
    `files[${index}]`, new Blob([images[index]], { type: "image/png" }), `XAUUSD_H1_${example.direction}_TEST.png`
  ));
  const response = await fetch(env.DISCORD_WEBHOOK_URL, { method: "POST", body: form, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Discord returned ${response.status}`);
}

// Format timestamps in 12-hour format.
function formatTime(timestamp, timeZone) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  }).format(new Date(timestamp));
}

function dateKey(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function timeParts(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "shortOffset"
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function recapSchedule(timestamp) {
  const ist = timeParts(timestamp, "Asia/Kolkata");
  // Recaps cover completed Monday–Friday sessions. Saturday reports Friday;
  // Sunday and Monday have no new completed weekday session to summarize.
  if (!["Tue", "Wed", "Thu", "Fri", "Sat"].includes(ist.weekday)) return null;
  const newYork = timeParts(timestamp, "America/New_York");
  const daylightTime = newYork.timeZoneName === "GMT-4";
  const targetHour = daylightTime ? "02" : "03";
  const due = Number(ist.hour) > Number(targetHour) ||
    (ist.hour === targetHour && Number(ist.minute) >= 30);
  if (!due) return null;
  const istDate = dateKey(timestamp, "Asia/Kolkata");
  const [year, month, day] = istDate.split("-").map(Number);
  const midnightUtc = Date.UTC(year, month - 1, day) - 330 * 60 * 1000;
  const reportTimestamp = midnightUtc + Number(targetHour) * 60 * 60 * 1000 + 30 * 60 * 1000;
  return {
    istDate,
    sessionDate: dateKey(reportTimestamp, "America/New_York"),
    weekday: ist.weekday
  };
}

function addDateDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Map a candle close into the Monday–Friday New York trading week.
// Sunday evening is the Monday session; Saturday and Sunday before the open
// are closed. A Friday close after 5:00 p.m. New York is not a live session.
function marketSessionDate(timestamp) {
  const parts = timeParts(timestamp, "America/New_York");
  const nyDate = dateKey(timestamp, "America/New_York");
  if (parts.weekday === "Sat") return null;
  if (parts.weekday === "Sun") {
    return Number(parts.hour) >= 17 ? addDateDays(nyDate, 1) : null;
  }
  if (parts.weekday === "Fri" &&
      (Number(parts.hour) > 17 || (parts.hour === "17" && parts.minute !== "00"))) {
    return null;
  }
  return nyDate;
}

function recapKey(sessionDate) {
  return `ny-session-v2:${SYMBOLS[0]}:H1:${sessionDate}`;
}

async function postRecap(env, kind, reportDate, content, deliveryDate = reportDate) {
  const sentKey = `${kind}-v2-sent:${SYMBOLS[0]}:H1:${deliveryDate}`;
  if (await env.ALERTS.get(sentKey)) return;
  const response = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Gold H1 Sweeps", content })
  });
  if (!response.ok) throw new Error(`Discord returned ${response.status}`);
  await env.ALERTS.put(sentKey, "sent", { expirationTtl: RECAP_TTL_SECONDS });
}

async function sendDailyRecap(env, sessionDate, deliveryDate) {
  const counts = JSON.parse(await env.ALERTS.get(recapKey(sessionDate)) || "{\"bullish\":0,\"bearish\":0}");
  const total = (counts.bullish || 0) + (counts.bearish || 0);
  const content = `📊 **GOLD H1 DAILY SWEEP RECAP — ${sessionDate} (New York session)**\n🟢 Bullish: **${counts.bullish || 0}**  |  🔴 Bearish: **${counts.bearish || 0}**  |  Total: **${total}**`;
  await postRecap(env, "daily", sessionDate, content, deliveryDate);
}

async function sendWeeklyRecap(env, fridayDate) {
  const mondayDate = addDateDays(fridayDate, -4);
  const lines = [];
  let total = 0;
  for (let day = 0; day < 5; day++) {
    const sessionDate = addDateDays(mondayDate, day);
    const counts = JSON.parse(await env.ALERTS.get(recapKey(sessionDate)) || "{\"bullish\":0,\"bearish\":0}");
    const count = (counts.bullish || 0) + (counts.bearish || 0);
    total += count;
    const name = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" })
      .format(new Date(`${sessionDate}T12:00:00Z`));
    lines.push(`**${name}:** ${count}`);
  }
  const content = `📊 **GOLD H1 WEEKLY SWEEP RECAP — ${mondayDate} to ${fridayDate}**\n${lines.join("  |  ")}\n**Week total:** ${total}`;
  await postRecap(env, "weekly", mondayDate, content);
}

async function sendDueRecaps(env) {
  const now = Date.now();
  const schedule = recapSchedule(now);
  if (!schedule || !env.DISCORD_WEBHOOK_URL || !env.ALERTS) return;
  try {
    await sendDailyRecap(env, schedule.sessionDate, schedule.istDate);
  } catch (error) {
    console.error("Daily recap delivery failed; retrying on the next cron:", error);
  }
  if (schedule.weekday === "Sat") {
    try {
      await sendWeeklyRecap(env, schedule.sessionDate);
    } catch (error) {
      console.error("Weekly recap delivery failed; retrying on the next cron:", error);
    }
  }
}

// Calculate C2 closing time from its opening timestamp.
function getC2CloseTime(c2, timeframe) {
  const openTimestamp = new Date(c2.openTime).getTime();

  if (!Number.isFinite(openTimestamp)) {
    throw new Error(`Invalid candle opening time: ${c2.openTime}`);
  }

  const duration = TIMEFRAMES.find(
    item => item.name === timeframe
  )?.duration;

  if (!duration) {
    throw new Error(`Unknown timeframe: ${timeframe}`);
  }

  return openTimestamp + duration;
}

// Retrieve completed candles from BiQuote.
async function getCandles(symbol, interval, limit = 100) {
  const url = `${API}/${symbol}/ohlc?interval=${interval}&limit=${limit}`;

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(
      `${symbol} ${interval}: API returned ${response.status}`
    );
  }

  const data = await response.json();

  if (!Array.isArray(data.bars)) {
    throw new Error(`${symbol} ${interval}: Invalid candle response`);
  }

  return data.bars
    .filter(bar =>
      bar.isOpen === false &&
      bar.openTime &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close)
    )
    .sort((a, b) =>
      new Date(a.openTime) - new Date(b.openTime)
    );
}

// Detect bullish and bearish C2 sweeps.
function detectSweep(c1, c2) {
  const signals = [];

  // Bearish: wick above C1 high, close below C1 high.
  if (c2.high > c1.high && c2.close < c1.high) {
    signals.push("BEARISH");
  }

  // Bullish: wick below C1 low, close above C1 low.
  if (c2.low < c1.low && c2.close > c1.low) {
    signals.push("BULLISH");
  }

  return signals;
}

// Build completed weekly candles from daily candles.
function buildWeeklyCandles(dailyBars) {
  const weeks = new Map();

  for (const bar of dailyBars) {
    const date = new Date(bar.openTime);
    const day = date.getUTCDay();
    const daysSinceMonday = (day + 6) % 7;

    const monday = new Date(date);
    monday.setUTCDate(date.getUTCDate() - daysSinceMonday);
    monday.setUTCHours(0, 0, 0, 0);

    const key = monday.toISOString();

    if (!weeks.has(key)) {
      weeks.set(key, {
        openTime: key,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close
      });
    } else {
      const week = weeks.get(key);
      week.high = Math.max(week.high, bar.high);
      week.low = Math.min(week.low, bar.low);
      week.close = bar.close;
    }
  }

  const now = new Date();

  return [...weeks.values()]
    .filter(week => {
      const nextMonday = new Date(week.openTime);
      nextMonday.setUTCDate(nextMonday.getUTCDate() + 7);
      return nextMonday <= now;
    })
    .sort((a, b) =>
      new Date(a.openTime) - new Date(b.openTime)
    );
}

// Generate a white candlestick chart using QuickChart.
async function generateChart(
  symbol,
  timeframe,
  direction,
  c1,
  c2,
  recentBars
) {
  const candles = recentBars.slice(-CHART_CANDLES);

  if (candles.length < 2) {
    throw new Error("Not enough candles to generate chart");
  }

  const c1Index = candles.findIndex(
    bar => bar.openTime === c1.openTime
  );

  const c2Index = candles.findIndex(
    bar => bar.openTime === c2.openTime
  );

  if (c1Index < 0 || c2Index < 0) {
    throw new Error("C1 or C2 not found in chart candles");
  }

  const sweepLevel = direction === "BEARISH"
    ? c1.high
    : c1.low;
  const chartLow = Math.min(...candles.map(bar => bar.low));
  const chartHigh = Math.max(...candles.map(bar => bar.high));
  const chartRange = Math.max(chartHigh - chartLow, Math.abs(chartHigh) * 0.001);
  const labelY = chartLow - chartRange * 0.08;

  const annotationColor = direction === "BEARISH"
    ? "#ff4d5e"
    : "#00d68f";

  const chartData = candles.map((bar, index) => ({
    x: index,
    o: bar.open,
    h: bar.high,
    l: bar.low,
    c: bar.close
  }));

  const chartConfig = {
    type: "candlestick",
    data: {
      datasets: [{
        label: `${symbol} ${timeframe}`,
        data: chartData,
        color: {
          up: "#16a34a",
          down: "#dc2626",
          unchanged: "#6b7280"
        },
        borderColor: {
          up: "#111827",
          down: "#111827",
          unchanged: "#111827"
        }
      }]
    },
    options: {
      responsive: false,
      animation: false,
      layout: {
        padding: {
          top: 20,
          right: 25,
          bottom: 15,
          left: 15
        }
      },
      plugins: {
        legend: {
          display: false
        },
        title: {
          display: true,
          text: `${symbol} | ${timeframe} | ${direction} SWEEP`,
          color: "#111827",
          font: {
            size: 20,
            weight: "bold"
          },
          padding: {
            top: 12,
            bottom: 18
          }
        },
        subtitle: {
          display: true,
          text: `${direction === "BEARISH" ? "C1 HIGH" : "C1 LOW"} ${sweepLevel}  |  C2 CLOSE ${c2.close}`,
          color: "#374151",
          font: { size: 12, weight: "bold" },
          padding: { bottom: 12 }
        },
        annotation: {
          annotations: {
            sweptLevel: {
              type: "line",
              yMin: sweepLevel,
              yMax: sweepLevel,
              borderColor: annotationColor,
              borderWidth: 2,
              borderDash: [7, 5],
              label: {
                display: true,
                content: direction === "BEARISH"
                  ? "C1 HIGH SWEPT"
                  : "C1 LOW SWEPT",
                position: "start",
                backgroundColor: annotationColor,
                color: "#ffffff",
                font: {
                  size: 11,
                  weight: "bold"
                }
              }
            },
            c1Label: {
              type: "label", xValue: c1Index, yValue: labelY, content: ["C1"],
              color: "#f97316", backgroundColor: "rgba(255,255,255,0)",
              font: { size: 13, weight: "bold" }
            },
            c2Label: {
              type: "label", xValue: c2Index, yValue: labelY, content: ["C2"],
              color: "#2563eb", backgroundColor: "rgba(255,255,255,0)",
              font: { size: 13, weight: "bold" }
            }
          }
        }
      },
      scales: {
        x: {
          type: "linear",
          min: 0,
          max: candles.length - 1,
          grid: {
            display: false
          },
          ticks: {
            display: false
          },
          title: {
            display: false
          }
        },
        y: {
          position: "right",
          grid: {
            display: false
          },
          min: labelY - chartRange * 0.04,
          max: chartHigh + chartRange * 0.1,
          ticks: {
            color: "#374151"
          }
        }
      }
    }
  };

  const response = await fetch(QUICKCHART_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      version: "4",
      format: "png",
      width: 1000,
      height: 650,
      devicePixelRatio: 2,
      backgroundColor: "#ffffff",
      chart: chartConfig
    })
  });

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      `Chart service returned ${response.status}: ${errorText.slice(0, 300)}`
    );
  }

  const imageBytes = await response.arrayBuffer();

  if (!imageBytes.byteLength) {
    throw new Error("Chart service returned an empty image");
  }

  return imageBytes;
}

// Send Discord alert with chart attachment.
async function sendAlert(
  env,
  symbol,
  timeframe,
  direction,
  c1,
  c2,
  recentBars
) {
  if (!env.DISCORD_WEBHOOK_URL) {
    throw new Error("Discord webhook secret is not configured");
  }

  const emoji = direction === "BULLISH" ? "🟢" : "🔴";
  const word = direction === "BULLISH" ? "Bullish" : "Bearish";
  const content = `${emoji} **${word} sweep**`;

  let imageBytes;

  try {
    imageBytes = await generateChart(
      symbol,
      timeframe,
      direction,
      c1,
      c2,
      recentBars
    );
  } catch (error) {
    console.error("Chart generation failed:", error);

    // Preserve the alert even if chart generation fails.
    const fallbackResponse = await fetch(env.DISCORD_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        username: "Gold H1 Sweeps",
        content: content + "\n⚠️ Chart image unavailable for this alert."
      })
    });

    if (!fallbackResponse.ok) {
      throw new Error(
        `Discord returned ${fallbackResponse.status}`
      );
    }

    return;
  }

  const form = new FormData();

  form.append("payload_json", JSON.stringify({
    username: "Gold H1 Sweeps",
    content
  }));

  form.append(
    "files[0]",
    new Blob([imageBytes], { type: "image/png" }),
    `${symbol}_${timeframe}_${direction}_C2.png`
  );

  const response = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    body: form
  });

  if (!response.ok) {
    throw new Error(`Discord returned ${response.status}`);
  }
}

// Process latest completed C1 and C2.
async function processTimeframe(
  env,
  symbol,
  timeframe,
  bars
) {
  if (bars.length < 2) {
    return { ok: true, symbol, timeframe, status: "waiting-for-two-closed-candles" };
  }

  const c1 = bars[bars.length - 2];
  const c2 = bars[bars.length - 1];
  const c2CloseTime = getC2CloseTime(c2, timeframe);
  const sessionDate = marketSessionDate(c2CloseTime);
  if (!sessionDate) {
    return { ok: true, symbol, timeframe, status: "outside-weekday-market-session", c2OpenTime: c2.openTime };
  }

  const signals = detectSweep(c1, c2);
  if (signals.length === 0) {
    return { ok: true, symbol, timeframe, status: "no-sweep", c2OpenTime: c2.openTime };
  }

  const results = [];
  for (const direction of signals) {
    const key =
      `c2:${symbol}:${timeframe}:${c2.openTime}:${direction}`;

    // Prevent repeated alerts for the same completed C2.
    if (await env.ALERTS.get(key)) {
      results.push({ direction, status: "already-alerted", key });
      continue;
    }

    await sendAlert(
      env,
      symbol,
      timeframe,
      direction,
      c1,
      c2,
      bars.slice(-CHART_CANDLES)
    );

    await env.ALERTS.put(key, "sent", {
      expirationTtl: STATE_TTL_SECONDS
    });
    const dailyKey = recapKey(sessionDate);
    const counts = JSON.parse(await env.ALERTS.get(dailyKey) || "{\"bullish\":0,\"bearish\":0}");
    const countKey = direction === "BULLISH" ? "bullish" : "bearish";
    counts[countKey] = (counts[countKey] || 0) + 1;
    await env.ALERTS.put(dailyKey, JSON.stringify(counts), { expirationTtl: RECAP_TTL_SECONDS });
    results.push({ direction, status: "alerted", key });
  }

  return { ok: true, symbol, timeframe, c2OpenTime: c2.openTime, results };
}

// Scan only Gold's completed H1 candles. The sweep test and candle delivery
// are intentionally the same as Kairox's implementation.
async function scanGold(env) {
  if (!env.DISCORD_WEBHOOK_URL) throw new Error("Discord webhook secret is not configured");
  if (!env.ALERTS) throw new Error("ALERTS KV binding is not configured");
  const bars = await getCandles("XAUUSD", "1h", 100);
  return processTimeframe(env, "XAUUSD", "H1", bars);
}

// ───────────── Early warnings (50% and 75% of the forming candle) ─────────────

// Send a plain text message (no chart).
async function sendText(env, content) {
  if (!env.DISCORD_WEBHOOK_URL) throw new Error("Discord webhook secret is not configured");
  const response = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Gold H1 Sweeps", content }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Discord returned ${response.status}`);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const sec = String(total % 60).padStart(2, "0");
  return `${m}:${sec}`;
}

// Retrieve all candles from BiQuote, including the one still forming.
async function getAllBars(symbol, interval, limit = 100) {
  const url = `${API}/${symbol}/ohlc?interval=${interval}&limit=${limit}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${symbol} ${interval}: API returned ${response.status}`);
  }
  const data = await response.json();
  if (!Array.isArray(data.bars)) {
    throw new Error(`${symbol} ${interval}: Invalid candle response`);
  }
  return data.bars
    .filter(bar =>
      bar.openTime &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close)
    )
    .sort((a, b) => new Date(a.openTime) - new Date(b.openTime));
}

// The forming candle (C2) and the closed candle before it (C1).
function splitLive(bars) {
  if (bars.length < 2) return null;
  const live = bars[bars.length - 1];
  const c1 = bars[bars.length - 2];
  if (live.isOpen !== true || c1.isOpen !== false) return null;
  return { c1, live };
}

function preAlertText(symbol, timeframe, direction, stage, c1, live, elapsedMs, durationMs, isTest) {
  const bullish = direction === "BULLISH";
  const emoji = bullish ? "🟢" : "🔴";
  const word = bullish ? "Bullish" : "Bearish";
  const headline = stage.pct === 50 ? "sweep possible" : "sweep still holding";
  const level = bullish
    ? `Wick is below C1 low ${c1.low}`
    : `Wick is above C1 high ${c1.high}`;
  const pctNow = Math.round(elapsedMs * 100 / durationMs);
  return (
    `${isTest ? "🧪 TEST · " : ""}${emoji} **${word} ${headline}** (${symbol} ${timeframe})\n` +
    `Candle is ${formatElapsed(elapsedMs)} in (${pctNow}%). ${level}, price is back inside at ${live.close}.`
  );
}

// Send an early warning for every sweep that is valid right now, once per candle, stage and direction.
async function sendPreAlerts(env, symbol, timeframe, state, stage) {
  const { c1, live } = state;
  const elapsed = Date.now() - new Date(live.openTime).getTime();

  for (const direction of detectSweep(c1, live)) {
    const key = `pre:${symbol}:${timeframe.name}:${live.openTime}:${stage.pct}:${direction}`;
    if (await env.ALERTS.get(key)) continue;

    await sendText(
      env,
      preAlertText(symbol, timeframe.name, direction, stage, c1, live, elapsed, timeframe.duration, false)
    );
    await env.ALERTS.put(key, "sent", { expirationTtl: 86400 });
  }
}

// Runs every minute. Waits for the 50% / 75% checkpoint when it is less than a minute away.
async function runPreAlerts(env) {
  if (!env.DISCORD_WEBHOOK_URL || !env.ALERTS) return;

  const symbol = "XAUUSD";
  const timeframe = TIMEFRAMES[0];
  let state = splitLive(await getAllBars(symbol, timeframe.interval, 10));
  if (!state) return;

  const openMs = new Date(state.live.openTime).getTime();
  const duration = timeframe.duration;

  // Same weekday-session rule as the confirmed alerts.
  if (!marketSessionDate(openMs + duration)) return;

  for (const stage of PRE_STAGES) {
    const checkAt = openMs + duration * stage.pct / 100;
    const windowEnd = openMs + duration * stage.endPct / 100;
    const now = Date.now();
    const wait = checkAt - now;

    if (wait > 0 && wait <= 60000) {
      // Checkpoint is less than a minute away: wait for it, then read fresh data.
      await sleep(wait);
      const fresh = splitLive(await getAllBars(symbol, timeframe.interval, 10));
      if (!fresh || fresh.live.openTime !== state.live.openTime) return;
      state = fresh;
      await sendPreAlerts(env, symbol, timeframe, state, stage);
    } else if (wait <= 0 && now < windowEnd) {
      // Checkpoint already passed (or the sweep formed after it): send now if still swept.
      await sendPreAlerts(env, symbol, timeframe, state, stage);
    }
  }
}


