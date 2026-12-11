"""Add Strava activities that the Google Sheet doesn't have yet to data/workouts.csv.
The sheet always wins: an activity is skipped if its Strava id is already in workouts.csv,
or if the sheet already has a workout of the same kind on the same day.
Run AFTER xlsx2csv.py (which rewrites workouts.csv from the sheet every time).

Usage: python3 scripts/strava_merge.py <activities.json> data
activities.json: a JSON list of activities as returned by the Strava connector's
list_activities (use_preferred_units=true), each optionally with "avg_hr" and "max_hr" added
from get_activity_performance. Only id, sport_type, start_local, name and summary are read;
the free-text Strava description is never copied."""
import csv, json, sys, os, re, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sanitize

TYPE = {"Swim": "Swim", "Run": "Run", "TrailRun": "Run", "VirtualRun": "Run", "Ride": "Ride", "VirtualRide": "Ride",
        "GravelRide": "Ride", "MountainBikeRide": "Ride", "EBikeRide": "Ride", "WeightTraining": "Strength",
        "HighIntensityIntervalTraining": "HIIT", "Pilates": "HIIT", "Workout": "Workout", "Walk": "Walk", "Hike": "Walk",
        "StairStepper": "Stair Stepper", "Elliptical": "Cardio", "Yoga": "Workout", "Crossfit": "HIIT"}
FAMILY = {"Swim": "swim", "Run": "run", "Ride": "ride", "Strength": "strength", "HIIT": "strength", "Workout": "strength",
          "Walk": "walk", "Stair Stepper": "cardio", "Cardio": "cardio"}

def fam(t):
    t = t.strip()
    if t in FAMILY: return FAMILY[t]
    tl = t.lower()
    for k in ("swim", "run", "ride", "bike", "walk"):
        if k in tl: return "ride" if k == "bike" else k
    if re.search(r"strength|hiit|pilates|workout|zumba|dance", tl): return "strength"
    return tl

def hms(s):
    s = int(round(s or 0)); h, m, sec = s // 3600, s % 3600 // 60, s % 60
    return f"{h}:{m:02d}:{sec:02d}" if h else f"{m}:{sec:02d}"

def row_for(a, header):
    sm = a.get("summary") or {}
    t = TYPE.get(a.get("sport_type", ""), a.get("sport_type", "Workout"))
    start = datetime.datetime.fromisoformat(a["start_local"])
    date = start.date().isoformat()
    desc = f'{a.get("name") or t} (Strava, auto-added), start {start.strftime("%-I:%M:%S %p")} PT; elapsed {hms(sm.get("elapsed_time"))}'
    if a.get("max_hr"): desc += f'; max HR {round(a["max_hr"])}'
    dist = ""
    if sm.get("distance"):
        dist = sm.get("distance_display") or f'{sm["distance"]} mi'
        if sm.get("swim_distance_display"):
            dist += f' ({sm["swim_distance_display"]})'
    kcal = f'{round(sm["total_calories"])} (Strava)' if sm.get("total_calories") else ""
    vals = {"date": date, "day": start.strftime("%a"), "activity type": t, "calories": kcal, "description": desc,
            "duration": f'{hms(sm.get("moving_time"))} (moving)', "distance": dist, "moving time": hms(sm.get("moving_time")),
            "avg hr": str(round(a["avg_hr"], 1)).removesuffix(".0") if a.get("avg_hr") else "",
            "status": "Auto (Strava, not yet in sheet)", "source": f'Strava https://www.strava.com/activities/{a["id"]}'}
    return [vals.get(h.strip().lower(), "") for h in header]

def main(src, out):
    path = os.path.join(out, "workouts.csv")
    with open(path, encoding="utf-8") as fh:
        rows = list(csv.reader(fh))
    h = next(i for i, r in enumerate(rows) if r and r[0] == "Date")
    header = rows[h]
    ti = [c.strip().lower() for c in header].index("activity type")
    text = "\n".join(",".join(r) for r in rows)
    have, cur = set(), None
    for r in rows[h + 1:]:
        if r and re.match(r"\d{4}-\d{2}-\d{2}$", r[0]): cur = r[0]
        if cur and len(r) > ti and r[ti]: have.add((cur, fam(r[ti])))
    acts = json.load(open(src, encoding="utf-8"))
    added = []
    for a in sorted(acts, key=lambda a: a["start_local"]):
        if str(a["id"]) in text: continue
        t = TYPE.get(a.get("sport_type", ""), a.get("sport_type", "Workout"))
        key = (a["start_local"][:10], fam(t))
        if key in have: continue
        have.add(key)
        added.append(row_for(a, header))
    if not added:
        print("strava: nothing to add"); return
    # the sheet is newest first: put each new row just above the first older dated row; sheet rows keep their order
    body = rows[h + 1:]
    for new in added:
        pos = next((i for i, r in enumerate(body) if r and re.match(r"\d{4}-\d{2}-\d{2}$", r[0]) and r[0] < new[0]), len(body))
        body.insert(pos, new)
    with open(path, "w", newline="", encoding="utf-8") as fh:
        csv.writer(fh, lineterminator="\n").writerows(rows[:h + 1] + body)
    sanitize.clean(path)
    for r in added: print("strava: added", r[0], r[ti], "|", r[[c.strip().lower() for c in header].index("description")][:70])

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "data")
