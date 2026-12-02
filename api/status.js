import https from "https";

// The slash inside "camsys%2Fsubway-alerts" must stay encoded. With a plain "/" the MTA
// answers 403 "Missing Authentication Token" from any IP, which looked like a block on
// Vercel's IP range. No API key is needed for this feed.
const ALERTS_URL =
  "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/camsys%2Fsubway-alerts.json";

const ALL_LINES = [
  "1","2","3","4","5","6","7",
  "A","C","E","B","D","F","M",
  "G","J","Z","L","N","Q","R","W","S"
];

// The MTA never fills in the GTFS "effect" field (0 of 192 alerts on 2026-12-01), so
// status comes from the MTA's own label in the Mercury extension instead
// (alert["transit_realtime.mercury_alert"].alert_type), with "Planned - " stripped.
const TYPE_STATUS = {
  "Suspended": "suspended", "Part Suspended": "suspended", "Severe Delays": "suspended",
  "No Scheduled Service": "suspended",
  "Delays": "delay", "Expect Delays": "delay", "Some Delays": "delay",
  "Reduced Service": "delay", "Slow Speeds": "delay",
  "Stops Skipped": "change", "Express to Local": "change", "Local to Express": "change",
  "Reroute": "change", "Trains Rerouted": "change", "Boarding Change": "change",
  "Multiple Changes": "change",
  // Not service problems: left out of line status and the alert list.
  "Station Notice": null, "Extra Service": null, "Extra Transfer": null, "Special Notice": null,
};

// Upcoming alerts (not in effect yet) show as "planned" if they start within this window.
const PLANNED_WINDOW_SECONDS = 7 * 24 * 3600;

function alertType(alert) {
  return alert["transit_realtime.mercury_alert"]?.alert_type || "";
}

function statusFor(alert, nowSec) {
  const type = alertType(alert).replace(/^Planned - /, "");
  const base = type in TYPE_STATUS ? TYPE_STATUS[type] : "change";
  if (base === null) return null;
  const periods = alert.active_period || [];
  const activeNow = periods.length === 0 || periods.some(p =>
    Number(p.start || 0) <= nowSec && nowSec <= Number(p.end || Infinity));
  if (activeNow) return base;
  const startsSoon = periods.some(p =>
    Number(p.start || 0) > nowSec && Number(p.start) - nowSec <= PLANNED_WINDOW_SECONDS);
  return startsSoon ? "planned" : null;   // expired or far off: ignore
}

function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    const options = {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; TrainCheck/1.0)",
        "Accept": "application/json",
        "Accept-Encoding": "identity",
      }
    };
    https.get(url, options, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`MTA returned status ${res.statusCode}`));
        return;
      }
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error("Failed to parse JSON")); }
      });
      res.on("error", reject);
    }).on("error", reject);
  });
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");

  try {
    const feed = await fetchJSON(ALERTS_URL);
    const entities = feed.entity || [];

    const alerts = [];
    const lineStatus = {};
    const priority = ["suspended","delay","change","planned","good"];
    const nowSec = Date.now() / 1000;

    for (const entity of entities) {
      if (!entity.alert) continue;
      const { alert } = entity;

      const lines = (alert.informed_entity || [])
        .map(e => e.route_id)
        .filter(Boolean);

      const status = statusFor(alert, nowSec);
      if (!status) continue;
      const title = alert.header_text?.translation?.[0]?.text || "Service alert";
      const detail = alert.description_text?.translation?.[0]?.text
        ?.replace(/<[^>]+>/g, "") || "";
      const start = alert.active_period?.[0]?.start;
      const time = start
        ? new Date(Number(start) * 1000).toLocaleTimeString("en-US", {
            hour: "numeric", minute: "2-digit",
          })
        : "Active";

      alerts.push({ id: entity.id, lines, status, title, detail, time });

      for (const line of lines) {
        const cur = lineStatus[line];
        if (!cur || priority.indexOf(status) < priority.indexOf(cur)) {
          lineStatus[line] = status;
        }
      }
    }

    for (const line of ALL_LINES) {
      if (!lineStatus[line]) lineStatus[line] = "good";
    }

    res.json({ alerts, lineStatus, updatedAt: new Date().toISOString() });

  } catch (err) {
    console.error("MTA fetch error:", err.message);
    res.status(500).json({ error: err.message });
  }
}