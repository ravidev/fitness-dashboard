"""Read-only check of the Google Sheet export for duplicate rows and for recent rows whose
formatting differs from earlier rows (other agents append to the sheet). Never changes anything.
Usage: python3 scripts/sheet_audit.py <sheet.xlsx> [days=7]
Prints one line per problem, or "sheet audit: ok"."""
import openpyxl, sys, re, datetime, collections

DAYS = int(sys.argv[2]) if len(sys.argv) > 2 else 7
wb = openpyxl.load_workbook(sys.argv[1])
cutoff = (datetime.date.today() - datetime.timedelta(days=DAYS)).isoformat()
problems = []
grouped = collections.defaultdict(list)  # (tab, column, issue) -> [(date, cell)]

def iso(v):
    if isinstance(v, datetime.datetime): return v.date().isoformat()
    if isinstance(v, datetime.date): return v.isoformat()
    s = str(v or "").strip()
    return s if re.match(r"\d{4}-\d{2}-\d{2}$", s) else None

def dated_rows(ws):
    rows = list(ws.iter_rows())
    h = next(i for i, r in enumerate(rows) if r[0].value == "Date")
    hdr = [str(c.value or "").strip() for c in rows[h]]
    out, cur = [], None
    for r in rows[h + 1:]:
        d = iso(r[0].value)
        if d: cur = d
        if cur and any(c.value not in (None, "") for c in r): out.append((cur, r, bool(d)))
    return hdr, out

def style(c):  # fill is ignored: the tabs use alternating row shading on purpose
    f = c.font
    return (f.name, f.sz or 10.0, bool(f.b), c.alignment.wrap_text)  # no size = the sheet default, 10

KIND = {"str": "text", "datetime": "a date", "time": "a time", "float": "a number", "int": "a number", "timedelta": "a duration"}

def check_format(tab, hdr, rows, cols):
    """Compare the newest DAYS of dated rows with the 14 dated rows just before them."""
    first = sorted([(d, r) for d, r, is_first in rows if is_first], key=lambda x: x[0], reverse=True)
    recent = [(d, r) for d, r in first if d >= cutoff]
    older = [(d, r) for d, r in first if d < cutoff][:14]
    if not older: return
    for name in cols:
        if name not in hdr: continue
        i = hdr.index(name)
        base_style = collections.Counter(style(r[i]) for _, r in older).most_common(1)[0][0]
        base_type = collections.Counter(type(r[i].value).__name__ for _, r in older if r[i].value not in (None, "")).most_common(1)
        base_type = base_type[0][0] if base_type else None
        for d, r in recent:
            c = r[i]
            if c.value in (None, ""): continue
            if style(c)[:3] != base_style[:3]:
                grouped[(tab, name, f"font {style(c)[0]} {style(c)[1]:g}pt{' bold' if style(c)[2] else ''}, earlier rows {base_style[0]} {base_style[1]:g}pt{' bold' if base_style[2] else ''}")].append((d, c.coordinate))
            if base_type and type(c.value).__name__ != base_type:
                grouped[(tab, name, f"stored as {KIND.get(type(c.value).__name__, type(c.value).__name__)}, earlier rows as {KIND.get(base_type, base_type)}")].append((d, c.coordinate))
            if isinstance(c.value, datetime.timedelta) and c.value >= datetime.timedelta(days=1):
                grouped[(tab, name, "minutes:seconds entered as hours (shows as days)")].append((d, c.coordinate))

# Workouts: one row per activity
hdr, rows = dated_rows(wb["Workouts"])
ti, si, di = hdr.index("Activity Type"), hdr.index("Source"), hdr.index("Description")
seen = collections.defaultdict(list)
for d, r, _ in rows:
    if d < cutoff: continue
    for sid in set(re.findall(r"strava\.com/activities/(\d+)", str(r[si].value or ""))):
        seen[("Strava activity " + sid,)].append(r[0].row)
    seen[(d, str(r[ti].value or "").strip(), str(r[di].value or "")[:60])].append(r[0].row)
for k, v in seen.items():
    if len(v) > 1: problems.append(f"Workouts duplicate {' / '.join(k)} in rows {v}")
check_format("Workouts", hdr, rows, ["Date", "Activity Type", "Calories", "Duration", "Moving Time", "Avg HR"])

# One row per date (Sleep, DailyStats); one per date+start (Naps)
for tab, key in (("Sleep", None), ("DailyStats", None), ("Naps", "Start (PT)")):
    if tab not in wb.sheetnames: continue
    hdr, rows = dated_rows(wb[tab])
    seen = collections.defaultdict(list)
    for d, r, is_first in rows:
        if not is_first or d < cutoff: continue
        k = (d, str(r[hdr.index(key)].value)) if key in hdr else (d,)
        seen[k].append(r[0].row)
    for k, v in seen.items():
        if len(v) > 1: problems.append(f"{tab} duplicate {' '.join(k)} in rows {v}")
    check_format(tab, hdr, rows, hdr[:6])

# Food log: the same item twice under the same meal heading on the same day
hdr, rows = dated_rows(wb["Food Log (items)"])
seen, meal = collections.defaultdict(list), {}
for d, r, is_first in rows:
    if d < cutoff: continue
    if is_first: meal[d] = ""
    if r[2].value: meal[d] = str(r[2].value).strip().lower()
    food = str(r[3].value or "").strip()
    if food and food.lower() != "daily total":
        seen[(d, meal[d], food, str(r[4].value))].append(r[0].row)
for k, v in seen.items():
    if len(v) > 1: problems.append(f"Food Log duplicate {k[0]} {k[1] or '(no meal)'}: '{k[2]}' in rows {v}")

for (tab, col, issue), hits in grouped.items():
    hits.sort(reverse=True)
    problems.append(f"{tab} '{col}': {issue} - " + ", ".join(f"{d} ({cell})" for d, cell in hits))
print("\n".join(problems) if problems else "sheet audit: ok")
