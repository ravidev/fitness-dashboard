// Loads each sheet tab (live published CSV first, /data snapshot as fallback)
// and turns the raw grid into clean records.
(function () {
  const CFG = window.FD_CONFIG;

  // ── fetching ────────────────────────────────────────────────
  function liveUrl(tab) {
    if (!CFG.publishedId || tab.gid == null || tab.live === false) return null;
    return `https://docs.google.com/spreadsheets/d/e/${CFG.publishedId}/pub?gid=${tab.gid}&single=true&output=csv&_=${Date.now()}`;
  }

  async function fetchText(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    const t = await r.text();
    if (/^\s*<(!doctype|html)/i.test(t)) throw new Error("got HTML, not CSV");
    return t;
  }

  async function loadTab(key) {
    const tab = CFG.tabs[key];
    const url = liveUrl(tab);
    if (url) {
      try { return { rows: grid(await fetchText(url)), source: "live" }; }
      catch (e) { console.warn(`Live fetch failed for ${tab.name}, using snapshot`, e); }
    }
    try { return { rows: grid(await fetchText(tab.file)), source: "snapshot" }; }
    catch (e) { console.warn(`No data for ${tab.name}`, e); return { rows: [], source: "missing" }; }
  }

  function grid(text) {
    return Papa.parse(text, { skipEmptyLines: false }).data.map(r => r.map(c => (c ?? "").trim()));
  }

  // ── value helpers ───────────────────────────────────────────
  const MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
  const iso = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  const isIsoDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);

  function num(s) {
    if (s == null) return null;
    const m = String(s).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  }

  // "1:14:36 (Strava)", "45:29 (moving)", "60 min", "~4 hr", "27.7 min", "11:08"
  function minutes(s) {
    if (!s) return null;
    s = String(s);
    let m = s.match(/(\d+):(\d{2}):(\d{2})/);
    if (m) return +m[1]*60 + +m[2] + +m[3]/60;
    m = s.match(/(\d+):(\d{2})/);
    if (m) return +m[1] + +m[2]/60;
    m = s.match(/([\d.]+)\s*(hr|hour|h)\b/i);
    if (m) return parseFloat(m[1]) * 60;
    m = s.match(/([\d.]+)\s*min/i);
    if (m) return parseFloat(m[1]);
    return null;
  }

  // "6.68 mi (10.75 km)", "2,221 yd", "1,250 yd", "10.05 km"
  function miles(s) {
    if (!s) return null;
    s = String(s).replace(/,/g, "");
    let m = s.match(/([\d.]+)\s*mi\b/i);   if (m) return parseFloat(m[1]);
    m = s.match(/([\d.]+)\s*yd/i);          if (m) return parseFloat(m[1]) / 1760;
    m = s.match(/([\d.]+)\s*km/i);          if (m) return parseFloat(m[1]) * 0.621371;
    m = s.match(/([\d.]+)\s*m\b/i);         if (m) return parseFloat(m[1]) / 1609.34;
    return null;
  }

  // "5h 14m" -> minutes
  function hm(s) {
    const m = String(s || "").match(/(\d+)h\s*(\d+)m/);
    return m ? +m[1]*60 + +m[2] : null;
  }

  // "Oct 24, 2027" -> Date
  function longDate(s) {
    const m = String(s || "").match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})/);
    if (!m || MONTHS[m[1].toLowerCase()] == null) return null;
    return new Date(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  }

  function sport(type) {
    const t = (type || "").toLowerCase();
    if (/swim/.test(t)) return "Swim";
    if (/bike|ride|cycl/.test(t)) return "Bike";
    if (/run|marathon/.test(t)) return "Run";
    if (/dance|zumba/.test(t)) return "Dance";
    if (/strength|hiit|weights|^workout/.test(t)) return "Strength";
    if (/walk|hike/.test(t)) return "Walk";
    if (/stair|step|int2|cardio|elliptical|row/.test(t)) return "Cardio";
    return "Other";
  }

  function findHeader(rows, firstCell) {
    return rows.findIndex(r => (r[0] || "").toLowerCase() === firstCell.toLowerCase());
  }

  // ── parsers ─────────────────────────────────────────────────
  function parseSleep(rows) {
    const h = findHeader(rows, "Date");
    const hd = rows[h].map(x => String(x || "").trim().toLowerCase());
    const at = n => hd.findIndex(x => x.startsWith(n));
    const iTot = at("total sleep"), iAdj = at("nap-adjusted score"), iAdjL = at("nap-adjusted label");
    const out = [];
    for (const r of rows.slice(h + 1)) {
      if (!isIsoDate(r[0])) continue;
      // bedtime as hours after 6 PM so midnight-crossing sorts correctly; accepts "23:13" and "12:24 AM"
      const bed = r[1], bedRel = clockToRel(bed);
      const sleepMin = hm(r[3]), nap = num(r[11]) || 0;
      out.push({
        date: r[0], bed, wake: r[2], sleepMin,
        deep: num(r[4]), light: num(r[5]), rem: num(r[6]), awake: num(r[7]),
        score: num(r[8]), label: r[9], hrv: num(r[10]), nap,
        totalMin: (iTot >= 0 && hm(r[iTot])) || (sleepMin != null ? sleepMin + nap : null),
        adjScore: iAdj >= 0 ? num(r[iAdj]) : null, adjLabel: iAdjL >= 0 ? r[iAdjL] : "",
        bedRel,
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  function parseWorkouts(rows) {
    const h = findHeader(rows, "Date");
    // find columns by their header, so new columns in the sheet don't shift anything
    const hd = rows[h].map(x => String(x || "").trim().toLowerCase());
    const at = (name, dflt) => { const i = hd.indexOf(name); return i >= 0 ? i : dflt; };
    const C = { type: at("activity type", 2), kcal: at("calories", 3), desc: at("description", 4), dur: at("duration", 5),
      dist: at("distance", 6), hr: at("avg hr", 7), src: at("source", 9) };
    const out = []; let cur = null;
    for (const r of rows.slice(h + 1)) {
      if (isIsoDate(r[0])) cur = r[0];
      else if (r[0]) continue;
      if (!cur || !r[C.type]) continue;
      const type = r[C.type];
      out.push({
        date: cur, type, sport: sport(type), race: /^race/i.test(type),
        kcal: num(r[C.kcal]), desc: r[C.desc], min: minutes(r[C.dur]), mi: miles(r[C.dist]), hr: num(r[C.hr]),
        estimated: /est\./i.test(r[C.kcal]), source: r[C.src], idx: out.length,
        startMin: startMinutes(r[C.desc]),
      });
    }
    // oldest first; same day: by start time when both rows have one, else by reversed sheet order (sheet is newest first)
    return out.sort((a, b) => a.date.localeCompare(b.date)
      || (a.startMin != null && b.startMin != null ? a.startMin - b.startMin : b.idx - a.idx));
  }
  // "start 4:07:46 PM PT" / "start 10:42 AM PT" in the description → minutes after midnight
  function startMinutes(desc) {
    const m = String(desc || "").match(/\bstart (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP]M)\b/i);
    if (!m) return null;
    return (+m[1] % 12 + (/p/i.test(m[4]) ? 12 : 0)) * 60 + +m[2] + (+m[3] || 0) / 60;
  }

  // Food log "Daily total" rows carry nutrition with real ISO dates; items give meal detail.
  function parseFood(rows) {
    const days = {}, items = [];
    let cur = null, meal = "";
    for (const r of rows) {
      if (isIsoDate(r[0])) { cur = r[0]; meal = ""; }
      else if (r[0]) continue;
      if (!cur) continue;
      if (r[2]) meal = normMeal(r[2]);
      if (/^daily total$/i.test(r[3])) {
        days[cur] = { date: cur, kcal: num(r[4]), protein: num(r[5]), carbs: num(r[6]), fat: num(r[7]), burn: num(r[10]) || 0 };
      } else if (r[3] && num(r[4]) != null) {
        items.push({ date: cur, meal: meal || "other", food: r[3], kcal: num(r[4]), protein: num(r[5]) || 0 });
      }
    }
    return { days, items };
  }

  function slotForHour(hr) {
    return hr < 10.5 ? "breakfast" : hr < 12 ? "morning" : hr < 15 ? "lunch" : hr < 17 ? "snacks" : hr < 19 ? "evening" : hr < 21.5 ? "dinner" : "night";
  }
  function normMeal(m) {
    const s = String(m).toLowerCase().trim();
    const f = parseFloat(s);
    if (/^[\d.]+$/.test(s) && f < 1) return slotForHour(f * 24); // spreadsheet time fraction
    const clock = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/);
    if (clock) { let h = +clock[1] % 12 + (clock[3] === "pm" ? 12 : 0); return slotForHour(h + (+clock[2] || 0) / 60); }
    if (/late|night/.test(s)) return "night";
    if (/break|pre-/.test(s)) return "breakfast";
    if (/morning/.test(s)) return "morning";
    if (/lunch|meal/.test(s)) return "lunch";
    if (/dinner/.test(s)) return "dinner";
    if (/evening/.test(s)) return "evening";
    return "snacks";
  }

  // DailyStats dates have no year ("Wed Nov 4"): walk newest→oldest and roll the year back at Jan→Dec.
  function parseWeights(rows) {
    const out = [];
    let year = new Date().getFullYear(), lastMonth = null;
    for (const r of rows) {
      const m = (r[0] || "").match(/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})$/);
      if (!m) continue;
      const mo = MONTHS[m[1].toLowerCase()];
      if (lastMonth != null && mo > lastMonth) year--;
      lastMonth = mo;
      const w = num(r[11]);
      const d = new Date(year, mo, +m[2]);
      if (d > new Date()) { year--; d.setFullYear(year); }
      if (w) out.push({ date: iso(d), weight: w });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  function parseRaces(rows) {
    const h = findHeader(rows, "Date");
    const out = [];
    for (const r of rows.slice(h + 1)) {
      const d = longDate(r[0]);
      if (!d || !r[1]) continue;
      out.push({
        date: iso(d), d, name: r[1], location: r[2], kind: r[3], status: r[4],
        finish: r[5], confirmation: r[6], cost: r[7], notes: r[8],
        possible: /^possible race/i.test(r[1]),
        completed: /^completed/i.test(r[4]) || /^partial/i.test(r[4]),
        likely: /check result|finish not confirmed/i.test(r[4]),
        considering: /consider|drawing|pending/i.test(r[4]),
        registered: /registered|entered/i.test(r[4]) && !/not registered|likely did not/i.test(r[4]),
        category: raceCat(r[3]),
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  function raceCat(k) {
    const s = (k || "").toLowerCase();
    if (/triathlon|aquathon/.test(s)) return /70\.3/.test(s) ? "70.3" : /full/.test(s) ? "Full IRONMAN" : "Triathlon";
    if (/half/.test(s)) return "Half marathon";
    if (/marathon/.test(s)) return "Marathon";
    return "Other";
  }

  // Google Health tab: several titled sections, each followed by a header row.
  function parseHealth(rows) {
    const sections = {};
    let title = null, header = null;
    for (const r of rows) {
      const first = r[0] || "", rest = r.slice(1).some(c => c);
      if (!first && !rest) { header = null; continue; }
      if (/BY YEAR/.test(first) && !rest) { title = first.split(" BY")[0].toLowerCase(); header = null; continue; }
      if (title && !header && first === "Year") { header = r; sections[title] = []; continue; }
      if (title && header && /^\d{4}$/.test(first)) {
        const o = {}; header.forEach((k, i) => k && (o[k] = r[i])); sections[title].push(o);
      }
    }
    return sections;
  }

  // Health Historical Daily: one row per date back to 2013 (Google Health / Fitbit + Garmin)
  function clockToRel(s) { // "12:18 AM" or "00:18" -> hours after 6 PM
    const m = String(s || "").match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
    if (!m) return null;
    let h = (m[3] ? +m[1] % 12 + (/pm/i.test(m[3]) ? 12 : 0) : +m[1]) + +m[2] / 60 - 18;
    return h < 0 ? h + 24 : h;
  }
  function parseHealthDaily(rows) {
    const h = findHeader(rows, "Date");
    const out = [];
    for (const r of rows.slice(h + 1)) {
      const d = isIsoDate(r[0]) ? r[0] : (longDate(r[0]) ? iso(longDate(r[0])) : null);
      if (!d) continue;
      out.push({ date: d, weight: num(r[2]), steps: num(r[3]), mi: num(r[4]), bed: r[5], wake: r[6], bedRel: clockToRel(r[5]), hours: num(r[7]), eff: num(r[8]), sys: num(r[9]), dia: num(r[10]) });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  function parseSummary(rows) {
    const kv = {};
    for (const r of rows) if (r[0] && r[1]) kv[r[0]] = r[1];
    return kv;
  }

  // ── public ──────────────────────────────────────────────────
  window.FD_DATA = {
    async loadAll() {
      const keys = Object.keys(CFG.tabs);
      const res = await Promise.all(keys.map(loadTab));
      const raw = Object.fromEntries(keys.map((k, i) => [k, res[i]]));
      let photos = [];
      try { photos = await (await fetch("data/photos.json", { cache: "no-store" })).json(); } catch {}
      const food = parseFood(raw.foodlog.rows);
      const recentWeights = parseWeights(raw.dailystats.rows);
      const sleep = parseSleep(raw.sleep.rows);
      const daily = parseHealthDaily(raw.healthDaily.rows);
      // Weight: historical daily values, with DailyStats winning for any date it has
      const wMap = new Map(daily.filter(x => x.weight).map(x => [x.date, x.weight]));
      for (const w of recentWeights) wMap.set(w.date, w.weight);
      const weights = [...wMap].map(([date, weight]) => ({ date, weight })).sort((a, b) => a.date.localeCompare(b.date));
      // Sleep hours: historical, with the Garmin Sleep tab winning where it has the night
      const sMap = new Map(daily.filter(x => x.hours).map(x => [x.date, { date: x.date, hours: x.hours, bedRel: x.bedRel, eff: x.eff }]));
      for (const s of sleep) if (s.sleepMin) sMap.set(s.date, { date: s.date, hours: s.sleepMin / 60, napH: (s.nap || 0) / 60, totalH: (s.totalMin || s.sleepMin) / 60, bedRel: s.bedRel, score: s.score });
      const sleepHistory = [...sMap.values()].sort((a, b) => a.date.localeCompare(b.date));
      const steps = daily.filter(x => x.steps).map(x => ({ date: x.date, steps: x.steps, mi: x.mi }));
      const bp = daily.filter(x => x.sys && x.dia).map(x => ({ date: x.date, sys: x.sys, dia: x.dia }));
      const sources = Object.fromEntries(keys.map(k => [k, raw[k].source]));
      return {
        sources,
        summary: parseSummary(raw.summary.rows),
        sleep, sleepHistory, steps, bp, photos,
        // Counting rule: chores and recovery (household tasks, sauna/hot tub) stay in the log but aren't training
        ...(() => { const all = parseWorkouts(raw.workouts.rows); all.forEach(w => w.counted = !(/household|recovery|chores/i.test(w.type) || /sauna|hot tub|household|chores/i.test(w.desc || ""))); return { workouts: all.filter(w => w.counted), allWorkouts: all }; })(),
        nutrition: Object.values(food.days).sort((a, b) => a.date.localeCompare(b.date)),
        foodItems: food.items,
        weights,
        races: parseRaces(raw.racelist.rows),
        health: parseHealth(raw.googleHealth.rows),
      };
    },
    util: { iso, num },
  };
})();
