"""Plumb engine: run a recipe over a retailer's files and produce the standard data.

    python3 -I plumb_engine.py <shopping_list.yaml> <recipe.yaml> <source_folder> <output_folder> [known_items.csv]

A report can arrive on its own. Only the parts that have a file are written, so loading the output leaves
every other part as it is. Sales and purchase reports speak for days, so several can be used together, such as one
per month: each day is read from one file only, so nothing counts twice. Reports name the items, so without an item list in the folder the names are
looked up in known_items.csv (item_code, item_name): the item list the shop brought in before.

The recipe says where each ingredient on the shopping list is in this retailer's files. This engine
only follows the recipe: it never guesses a column. Everything it fixes, rejects or cannot match is
written to issues.csv, every cross-check to checks.csv, and which Plumb features are unlocked to
features.csv.

Layouts it can read (Accurate report styles; marketplaces and spreadsheets add readers later):
  table            one header row (or two stacked), one row per record
  grouped_by_item  item name on its own row, then that item's lines, then a subtotal row
  per_document     document fields (Nomor #, Tanggal, ...) then a small table of lines, repeated
"""
import csv, datetime as dt, fnmatch, hashlib, os, re, sys, warnings, zipfile
from collections import Counter, defaultdict
import openpyxl, yaml
from openpyxl.utils import column_index_from_string

warnings.filterwarnings('ignore')
MONTHS = {'jan': 1, 'feb': 2, 'mar': 3, 'apr': 4, 'mei': 5, 'may': 5, 'jun': 6, 'jul': 7, 'agu': 8, 'agt': 8,
          'aug': 8, 'sep': 9, 'okt': 10, 'oct': 10, 'nov': 11, 'des': 12, 'dec': 12}


BY_DAY = ('sales', 'purchases')                                # parts that several files can share, each file giving its own days
TIMED = ('sales', 'purchases', 'stock', 'stock_rollforward')   # every part but the item list belongs to dates
NO_ITEM_LIST = 3                                              # exit code: the lines name items, and nothing says which items those are


# ---------------------------------------------------------------- small helpers
def norm_name(s):
    """Names are matched after upper-casing and removing all spaces ('A /B' == 'a/b')."""
    return re.sub(r'\s+', '', str(s)).upper()

def parse_date(v, order='dmy'):
    """order: how 03/04/2026 is meant in this report, day first (dmy) or month first (mdy)."""
    if isinstance(v, dt.datetime): return v.date()
    if isinstance(v, dt.date): return v
    s = str(v).strip()
    m = re.match(r'(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)', s)
    if m: return dt.date(int(m[1]), int(m[2]), int(m[3]))
    m = re.match(r'(\d{1,2})[ /.-]([A-Za-z]{3})[a-z]*[ /.-](\d{4})', s)
    if m: return dt.date(int(m[3]), MONTHS[m[2].lower()[:3]], int(m[1]))
    m = re.match(r'(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})', s)
    if m: return dt.date(int(m[3]), int(m[1]), int(m[2])) if order == 'mdy' else dt.date(int(m[3]), int(m[2]), int(m[1]))
    raise ValueError(f'not a date: {s!r}')

def parse_number(v, decimal=None):
    """decimal: the sign before the decimals in this report, ',' (1.234,5) or '.' (1,234.5). Without it, told from the number."""
    if isinstance(v, (int, float)): return float(v)
    s = re.sub(r'(?i)rp\.?|idr|\s', '', str(v))
    if re.fullmatch(r'\(.+\)', s): s = '-' + s[1:-1]                                       # (1.000) is a minus in bookkeeping
    if decimal: return float(s.replace('.' if decimal == ',' else ',', '').replace(',', '.'))
    if re.fullmatch(r'-?[\d.]+,\d+', s) or re.fullmatch(r'-?\d{1,3}(\.\d{3})+', s):   # 1.234,56 / 1.234
        s = s.replace('.', '').replace(',', '.')
    return float(s)

def sha256(path):
    with open(path, 'rb') as f: return hashlib.sha256(f.read()).hexdigest()

def cells(row):
    return [(i, v) for i, v in enumerate(row) if v is not None and str(v).strip() != '']

def share_days(files):
    """Give every day to one file. files: [(first, last, [(date, document) of each line])], the one to trust first.
    Returns, per file, the lines it gives, how many days it gives, and the documents it alone has on days another
    file was trusted for. Then the stretches of days that all files cover together."""
    taken, given = set(), []
    for first, last, lines in files:
        days = set(range(first.toordinal(), last.toordinal() + 1)) - taken
        given.append((days, [i for i, (d, _) in enumerate(lines) if d.toordinal() in days])); taken |= days
    held = {files[f][2][i][1] for f, (_, keep) in enumerate(given) for i in keep}
    out = []
    for (_, _, lines), (days, keep) in zip(files, given):
        rest = {doc for d, doc in lines if d.toordinal() not in days}
        out.append(dict(keep=keep, days=len(days), only_here=len(rest - held), others=len(rest)))
    stretches = []
    for d in sorted(taken):
        if stretches and d == stretches[-1][1] + 1: stretches[-1][1] = d
        else: stretches.append([d, d])
    return out, [(dt.date.fromordinal(a), dt.date.fromordinal(b)) for a, b in stretches]


MOST_CELLS = 5_000_000


def open_excel(source):
    """An Excel file, opened, unless it merges so many cells that opening alone would fill the memory. source: a path or a file."""
    total = 0
    with zipfile.ZipFile(source) as z:
        for name in z.namelist():
            if name.startswith("xl/media/"): continue
            for a, b, c, d in re.findall(rb"""mergeCell\s[^<>]{0,99}?\bref\s*=\s*["']\$?([A-Z]{1,3})\$?(\d{1,7}):\$?([A-Z]{1,3})\$?(\d{1,7})""", z.read(name), re.I):
                wide, high = (column_index_from_string(c.decode()) - column_index_from_string(a.decode())), int(d) - int(b)
                total += (abs(wide) + 1) * (abs(high) + 1)
    if total > MOST_CELLS: raise ValueError("the file merges too many cells to read")
    if hasattr(source, "seek"): source.seek(0)
    return openpyxl.load_workbook(source, data_only=True)


def sheet_rows(ws):
    """The rows of an Excel sheet. One value or some colour in a far corner makes a small file count as billions of empty cells,
    so a sheet that large is read only as far as it has values, and not at all when those really are that far apart."""
    if ws.max_row * ws.max_column <= MOST_CELLS: return list(ws.iter_rows(values_only=True))
    filled = [at for at, cell in ws._cells.items() if cell.value is not None]
    down, across = max((r for r, _ in filled), default=1), max((c for _, c in filled), default=1)
    if down * across > MOST_CELLS: raise ValueError(f"the sheet {ws.title[:40]} is too large to read")
    return list(ws.iter_rows(max_row=down, max_col=across, values_only=True))


class Run:
    def __init__(self, shopping, recipe, src, out, known=()):
        self.known, self.sent, self.lost, self.covers = known, set(), Counter(), {}   # items from before; parts that have a file; lines with no item; days each part covers
        self.shop, self.recipe, self.src, self.out = shopping, recipe, src, out
        self.skip = [re.compile(p) for p in recipe.get('skip_rows', [])]
        self.issues, self.checks, self.files = [], [], []
        self.data = defaultdict(list)          # section -> standard records
        self.enrich = []                         # (file spec, records) applied after loading
        self.names = {}                          # normalised name -> (item_code, method)
        self.decimal, self.order = None, 'dmy'   # how the report being read writes its numbers and dates
        self.sub_ok = {}                         # file -> [subtotals that add up, that do not]
        self.found = {}                          # 'section.ingredient' -> True/False/'unknown'

    def num(self, v): return parse_number(v, self.decimal)
    def day(self, v): return parse_date(v, self.order)

    def issue(self, file, row, rule, severity, detail):
        self.issues.append(dict(file=file, row=row, rule=rule, severity=severity, detail=detail))

    def check(self, name, ok, detail):
        self.checks.append(dict(check=name, status='pass' if ok else 'fail', detail=detail))

    # ------------------------------------------------------------ file choice and labels
    def label(self, path, rows):
        lab = {k: v for k, v in self.recipe['file_label'].items() if not isinstance(v, dict)}
        pr = self.recipe['file_label']['printed_at']
        m = re.search(pr['from_filename'], os.path.basename(path))
        lab['printed_at'] = dt.datetime.strptime(m[1], pr['format']) if m else None
        pat = re.compile(self.recipe['file_label']['covers']['find_text'])
        for r in rows[:12]:
            for _, v in cells(r):
                if isinstance(v, str) and pat.search(v):
                    dates = re.findall(r'\d{1,2}[ /.-][A-Za-z]{3,9}[ /.-]\d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{4}-\d{2}-\d{2}', v)
                    if not dates: continue
                    lab['covers_from'], lab['covers_to'] = self.day(dates[0]), self.day(dates[-1])
        # nothing can be known about days after the report was printed, even when it was asked for the whole year
        if lab.get('covers_to') and lab['printed_at']: lab['covers_to'] = max(lab['covers_from'], min(lab['covers_to'], lab['printed_at'].date()))
        return lab

    def ranked(self, spec, items_day):
        """Every run of one report, the one to trust first, and why that one."""
        found = sorted(os.path.join(self.src, f) for f in os.listdir(self.src) if fnmatch.fnmatch(f, spec['match']))
        if not found: return [], ''
        stamped = []
        for f in found:
            m = re.search(self.recipe['file_label']['printed_at']['from_filename'], os.path.basename(f))
            stamped.append((m[1] if m else '', f))
        stamped.sort()
        if items_day and self.recipe.get('pick_run') == 'same_day_as_items':
            same = [f for s, f in stamped if s[:6] == items_day]
            if same:
                return same[-1:] + [f for _, f in reversed(stamped) if f != same[-1]], 'another run of the same report was used'
            self.issue(spec['match'], '', 'RUN_NOT_SAME_DAY', 'warn', 'no run printed on the item-list day; using the latest')
        return [f for _, f in reversed(stamped)], 'older run of the same report'

    def pick(self, spec, items_day):
        """The one run to use of a report that describes the shop at one moment."""
        paths, why = self.ranked(spec, items_day)
        for f in reversed(paths[1:]): self.files.append(dict(file=os.path.basename(f), used='no', reason=why))
        return paths[0] if paths else None

    def gather(self, spec, items_day):
        """Every run of a sales or purchase report, each cut down to the days it gives: [(entry, records)], and the days covered."""
        sec, runs = spec['sections'][0], []
        for path in self.ranked(spec, items_day)[0]:
            lab, out, entry = self.records(path, spec)
            days = [s[sec]['date'] for s in out if s[sec].get('date')] + [d for d in (lab.get('covers_from'), lab.get('covers_to')) if d]
            runs.append((entry, out, days))
        runs = [r for r in runs if r[2]] or runs[:1]
        if not runs or not runs[0][2]: return [(e, o) for e, o, _ in runs], []
        shares, covered = share_days([(min(d), max(d), [(s[sec]['date'], s[sec].get('document_no')) for s in o]) for _, o, d in runs])
        best, result = runs[0][0]['file'], []
        for (entry, out, _), share in zip(runs, shares):
            entry.update(rows_loaded=len(share['keep']), days_given=share['days'], only_here=share['only_here'])
            if share['only_here']:
                entry['other_shop'] = share['only_here'] * 2 > share['others']       # most of it is nowhere else: not an older run of the same thing
                self.issue(entry['file'], '', 'DOCUMENTS_IN_ONE_RUN_ONLY', 'error' if entry['other_shop'] else 'warn',
                           f"{share['only_here']} documents are on days taken from another file, and are not in it")
            if not share['days']: entry.update(used='no', reason=f'every day in it is in {best}' if len(runs) == 2 else 'every day in it is in the other files')
            result.append((entry, [out[i] for i in share['keep']]))
        return result, covered

    # ------------------------------------------------------------ readers
    def header_map(self, rows, spec):
        want, n = spec['header_row']['contains'], spec['header_row'].get('rows', 1)
        for i, r in enumerate(rows):
            if any(isinstance(v, str) and v.strip() == want for _, v in cells(r)):
                if n == 1:
                    return i, {str(v).strip(): c for c, v in cells(r)}
                top, sub, cols, group = dict(cells(r)), dict(cells(rows[i + 1])), {}, None
                for c in range(max(list(top) + list(sub)) + 1):
                    if c in top: group = str(top[c]).strip()
                    if c in sub and group: cols[f'{group} > {str(sub[c]).strip()}'] = c
                    elif c in top: cols[group] = c
                return i, cols
        raise ValueError(f"header row {want!r} not found")

    def is_skip(self, r):
        cs = cells(r)
        return not cs or (isinstance(cs[0][1], str) and any(p.search(cs[0][1].strip()) for p in self.skip))

    def read(self, path, spec):
        self.decimal, self.order = spec.get('decimal'), spec.get('dates', 'dmy')
        rows = sheet_rows(open_excel(path).active)
        lab = self.label(path, rows)
        _, cols = self.header_map(rows, spec)
        key = cols[spec['row_is_data']['header']]
        pat = re.compile(spec['row_is_data']['pattern'])
        down, last = [cols[h] for h in spec.get('fill_down', [])], {}      # written on the first line only: the lines under it mean the same
        dropped = {cols[h] for h in spec.get('drop', []) if h in cols}
        recs, ctx, prev_kind, sub_sum = [], {}, None, None
        fname = os.path.basename(path)

        def is_data(r):
            v = r[key] if key < len(r) else None
            return v is not None and pat.search(str(v).strip())

        hdr = spec['header_row']['contains']
        for n, r in enumerate(rows, start=1):
            if self.is_skip(r): continue
            cs = cells(r)
            if any(isinstance(v, str) and v.strip() == hdr for _, v in cs): continue   # header repeated on each page
            if spec['header_row'].get('rows', 1) == 2 and cs and all(isinstance(v, str) for _, v in cs) and key not in dict(cs): continue  # second header row
            if spec['layout'] == 'per_document':
                labels = {str(v).strip(): c for c, v in cs if isinstance(v, str)}
                hit = False
                for field, text in spec['doc_fields'].items():
                    if text in labels:
                        after = [v for c, v in cs if c > labels[text] and str(v).strip() != ':']
                        if after:
                            if field == 'document_no': ctx = {}
                            ctx[field] = after[0]; hit = True
                if hit: prev_kind = 'doc'; continue
            for c in down:
                if c < len(r) and r[c] not in (None, ''): last[c] = r[c]
            if is_data(r):
                if down: r = [last.get(c, v) if c in down else v for c, v in enumerate(r)]
                rec = {h: r[c] for h, c in cols.items() if c < len(r) and c not in dropped}
                rec.update({'_row': n, '_ctx': dict(ctx)})
                recs.append(rec); prev_kind = 'data'
                if sub_sum is not None and 'subtotal_check' in spec:
                    sub_sum[0] += self.num(rec[spec['subtotal_check']['header']] or 0)
                continue
            # rows that are not data: item header, category, name continuation, subtotal
            if spec['layout'] == 'grouped_by_item' and len(cs) == 1 and cs[0][0] == ord(spec['item_row']['column']) - 65:
                name = str(cs[0][1]).strip()
                if prev_kind == 'item':                  # name cut by a page break: join the parts
                    ctx['item_name'] += ' ' + name
                    self.issue(fname, n, 'NAME_SPLIT_BY_PAGE_BREAK', 'info', f"joined into {ctx['item_name']!r}")
                else:
                    ctx = {'item_name': name}; sub_sum = [0.0]
                prev_kind = 'item'; continue
            if spec['layout'] == 'grouped_by_item' and sub_sum is not None and cs and all(isinstance(v, (int, float)) for _, v in cs):
                q = r[cols[spec['subtotal_check']['header']]]
                ok = abs(sub_sum[0] - self.num(q)) < 1e-6
                if not ok: self.issue(fname, n, 'SUBTOTAL_MISMATCH', 'error', f"{ctx.get('item_name')}: lines {sub_sum[0]} vs subtotal {q}")
                self.sub_ok[fname] = self.sub_ok.get(fname, [0, 0]); self.sub_ok[fname][0 if ok else 1] += 1
                sub_sum = None; prev_kind = 'sub'; continue
            if spec['layout'] == 'table' and 'name_continues' in spec and len(cs) == 1 and cs[0][0] == cols[spec['name_continues']['header']] and prev_kind == 'data':
                h = spec['name_continues']['header']
                recs[-1][h] = f"{str(recs[-1][h]).strip()} {str(cs[0][1]).strip()}"
                self.issue(fname, n, 'NAME_SPLIT_BY_PAGE_BREAK', 'info', f'joined into {recs[-1][h]!r}')
                continue
            if spec['layout'] == 'table' and 'group_row' in spec and len(cs) == 1:
                ctx = {'group': str(cs[0][1]).strip()}; prev_kind = 'group'; continue
            if spec['layout'] == 'per_document' and 'doc_total_check' in spec and cs and all(isinstance(v, (int, float)) for _, v in cs) and ctx.get('document_no'):
                total = sum(self.num(x[spec['doc_total_check']['lines']] or 0) for x in recs if x['_ctx'].get('document_no') == ctx['document_no'])
                want = self.num(ctx.get(spec['doc_total_check']['equals_doc_field'], 0))
                ok = abs(total - want) < 1
                if not ok: self.issue(fname, n, 'DOC_TOTAL_MISMATCH', 'error', f"{ctx['document_no']}: lines {total} vs {want}")
                self.sub_ok[fname] = self.sub_ok.get(fname, [0, 0]); self.sub_ok[fname][0 if ok else 1] += 1
                prev_kind = 'sub'; continue
            prev_kind = 'other'
        return lab, recs, sha256(path)

    # ------------------------------------------------------------ recipe -> standard records
    def value(self, ing, rec, lab, fname):
        if 'fixed' in ing: return ing['fixed']
        if 'from_label' in ing: return lab[ing['from_label']]
        if ing.get('from_group_row'): return rec['_ctx'].get('group')
        if ing.get('from_item_row'): return rec['_ctx'].get('item_name')
        if 'from_doc_field' in ing: return rec['_ctx'].get(ing['from_doc_field'])
        if 'header' in ing:
            hs = ing['header'] if isinstance(ing['header'], list) else [ing['header']]
            vals = [rec.get(h) for h in hs]
            if 'map_prefix' in ing:
                s = str(vals[0]).strip()
                for p, out in ing['map_prefix'].items():
                    if s.startswith(p): return out
                raise ValueError(f'no line type for {s!r}')
            if 'map' in ing:
                s = str(vals[0]).strip()
                if s not in ing['map']: raise ValueError(f'unknown value {s!r}')
                return ing['map'][s]
            if 'by_sign' in ing: return ing['by_sign']['minus' if self.num(vals[0] or 0) < 0 else 'plus']
            if ing.get('combine') == 'sum': return sum(self.num(v or 0) for v in vals)
            v = vals[0]
            if isinstance(v, str): v = v.strip()
            if ing.get('absolute') and v is not None: v = abs(self.num(v))
            return v
        return None

    def records(self, path, spec):
        """One file as standard records: its label, the records, and its line for source_files.csv."""
        fname = os.path.basename(path)
        lab, recs, digest = self.read(path, spec)
        rejected, out = 0, []
        for rec in recs:
            try:
                std = defaultdict(dict)
                for k, ing in spec['ingredients'].items():
                    if ing.get('found') is False or 'same_as' in ing or 'derived' in ing: continue
                    sec, name = k.split('.', 1)
                    v = self.value(ing, rec, lab, fname)
                    if name in ('date', 'as_of', 'period_from', 'period_to') and v is not None: v = self.day(v)
                    elif self.shop[sec][name]['type'] in ('number', 'money') and v is not None and v != 'unknown': v = self.num(v)
                    elif name == 'item' and ing.get('is') == 'item_code': v = str(v).strip()
                    std[sec][name] = v
                    if ing.get('is'): std[sec]['_item_is'] = ing['is']
                for sec in std:
                    if sec in BY_DAY and spec.get('role') != 'enrich' and not std[sec].get('date'): raise ValueError('no date')
                    std[sec].update(_file=fname, _row=rec['_row'], _doc=rec['_ctx'].get('document_no'))
                    for f in ('business', 'channel', 'currency'):
                        if f in lab and sec in BY_DAY: std[sec][f] = lab[f]
                if 'stock' in std: std['stock']['item'] = std['items']['item_code']
                out.append(std)
            except Exception as e:
                rejected += 1
                self.issue(fname, rec['_row'], 'ROW_REJECTED', 'error', str(e))
        ok, bad = self.sub_ok.get(fname, [0, 0])
        return lab, out, dict(file=fname, used='yes', sections='+'.join(spec['sections']) + (' (enrich)' if spec.get('role') == 'enrich' else ''),
                              sha256=digest[:16], printed_at=lab['printed_at'], covers_from=lab.get('covers_from'), covers_to=lab.get('covers_to'),
                              rows_read=len(recs), rows_loaded=len(out), rows_rejected=rejected, subtotals_ok=ok, subtotals_bad=bad)

    def load(self):
        specs = self.recipe['files']
        items_spec = next((s for s in specs if 'items' in s['sections']), None)
        items_path = self.pick(items_spec, None) if items_spec else None
        items_day = re.search(self.recipe['file_label']['printed_at']['from_filename'], os.path.basename(items_path))[1][:6] if items_path else None
        if not items_path and not self.known:
            print('no item list: put it in the folder with these reports, or give the known items')
            sys.exit(NO_ITEM_LIST)
        for spec in specs:
            for k, ing in spec['ingredients'].items():
                if 'same_as' in ing: continue
                state = ing.get('found', True)
                if ing.get('fixed') == 'unknown' or ing.get('includes_ppn') == 'unknown': state = 'unknown'
                self.found[k] = state if self.found.get(k) is not True else True
            enrich = spec.get('role') == 'enrich'
            if enrich:                                     # invoices: a document is read from the first file that has it
                runs, seen = [], set()
                for path in self.ranked(spec, items_day)[0]:
                    _, out, entry = self.records(path, spec)
                    fresh = [s for s in out if s['purchases']['_doc'] not in seen]
                    seen |= {s['purchases']['_doc'] for s in out}
                    entry['rows_loaded'] = len(fresh)
                    if out and not fresh: entry.update(used='no', reason='every document in it is in another file')
                    runs.append((entry, fresh))
            elif set(spec['sections']) <= set(BY_DAY):
                runs, days = self.gather(spec, items_day)
                if days: self.covers[spec['sections'][0]] = days
            else:
                path = items_path if spec is items_spec else self.pick(spec, items_day)
                runs = [self.records(path, spec)[:0:-1]] if path else []
            if not runs:
                self.issue(spec['match'], '', 'FILE_MISSING', 'info', 'not in this folder, so what it fills is left as it is')
                continue
            self.files += [entry for entry, _ in runs]
            out = [s for _, some in runs for s in some]
            if spec.get('one_per_item'):                   # a list that names an item twice: the person said which line counts
                one = {}
                for s in out if spec['one_per_item'] == 'last' else reversed(out): one[s['items']['item_code']] = s
                out = list(one.values())
            if enrich:
                self.enrich.append((spec, [s['purchases'] for s in out])); continue
            self.sent |= set(spec['sections'])
            for s in out:
                for sec, r in s.items(): self.data[sec].append(r)
        self.resolve_items()
        self.apply_enrich()
        self.derive_units()

    # ------------------------------------------------------------ item identity
    def resolve_items(self):
        listed = self.data['items'] if 'items' in self.sent else self.known
        for it in listed:
            self.names[norm_name(it['item_name'])] = (it['item_code'], 'item list')
        for name, code in (self.recipe.get('manual_names') or {}).items():
            self.names[norm_name(name)] = (str(code), 'manual')
        codes = {it['item_code'] for it in listed}
        for sec in ('sales', 'purchases', 'stock_rollforward'):
            keep = []
            for r in self.data[sec]:
                if r.pop('_item_is', 'item_name') == 'item_code' or r['item'] in codes:
                    if r['item'] in codes: keep.append(r); continue
                hit = self.names.get(norm_name(r['item']))
                if hit:
                    r['item_name_seen'] = r['item']; r['item'] = hit[0]; keep.append(r)
                else:
                    self.lost[(sec, r['item'])] += 1
                    self.issue(r['_file'], r['_row'], 'ITEM_NOT_MATCHED', 'error', f"{sec}: {r['item']!r} matches no item; add it under manual_names")
            self.data[sec] = keep

    def apply_enrich(self):
        # join on document number + item code (per_document records carry their document number)
        for spec, recs in self.enrich if 'purchases' in self.sent else []:
            idx = defaultdict(list)
            for r in recs: idx[(r['_doc'], r['item'])].append(r)
            matched = 0
            for p in self.data['purchases']:
                hits = idx.get((p.get('document_no'), p['item']))
                if not hits: continue
                matched += 1
                p['supplier'] = hits[0].get('supplier')
                costs = {h.get('unit_cost') for h in hits}
                p['_unit_cost'] = hits[0].get('unit_cost')
                if len(costs) > 1: self.issue(hits[0]['_file'], hits[0]['_row'], 'COST_DIFFERS_ON_SAME_DOC', 'warn', f"{p['document_no']} {p['item']}: {sorted(costs)}")
            self.check('purchase lines matched to an invoice line', matched == len(self.data['purchases']),
                       f"{matched} of {len(self.data['purchases'])} purchase lines got supplier and unit cost")

    def derive_units(self):
        seen = defaultdict(Counter)
        for sec in ('sales', 'purchases'):
            for r in self.data[sec]:
                if r.get('unit_written'): seen[r['item']][r['unit_written'].lower()] += 1
        for it in self.data['items']:
            c = seen.get(it['item_code'])
            it['unit'] = c.most_common(1)[0][0] if c else it.get('unit')
            if c and len(c) > 1: self.issue('items', '', 'MIXED_UNITS', 'warn', f"{it['item_code']} {it['item_name']}: {dict(c)}")
        self.found['items.unit'] = True

    # ------------------------------------------------------------ cross-checks
    def reconcile(self):
        items = {i['item_code']: i for i in self.data['items']}
        rf = {r['item']: r for r in self.data['stock_rollforward']}
        stock = {s['item']: s for s in self.data['stock']}
        bad = 0
        for r in rf.values():
            if abs(r['opening_qty'] + r['purchased_qty'] - r['sold_qty'] + r['adjustment_qty'] - r['closing_qty']) > 1e-6: bad += 1
        self.check('roll-forward adds up (opening + purchased - sold + adjusted = closing)', bad == 0, f'{len(rf) - bad} of {len(rf)} items')
        rows, mism = [], Counter()
        for code, it in items.items():
            if it['item_kind'] != 'stock': continue
            r, s = rf.get(code), stock.get(code)
            end = r['period_to'] if r else (s['as_of'] if s else None)
            sold = sum((1 if x['line_type'] == 'sale' else -1) * x['quantity'] for x in self.data['sales'] if x['item'] == code and (end is None or x['date'] <= end))
            bought = sum((1 if x['line_type'] == 'purchase' else -1) * x['quantity'] for x in self.data['purchases'] if x['item'] == code and (end is None or x['date'] <= end))
            row = dict(item_code=code, item_name=it['item_name'], sold_lines=sold, bought_lines=bought)
            if r:
                if abs(r['sold_qty'] - sold) > 1e-6: mism['sold'] += 1
                if abs(r['purchased_qty'] - bought) > 1e-6: mism['bought'] += 1
                exp = r['opening_qty'] + bought - sold + r['adjustment_qty']
                row.update(opening=r['opening_qty'], adjusted=r['adjustment_qty'], report_sold=r['sold_qty'], report_bought=r['purchased_qty'], expected=exp)
            if s: row.update(stock_on_hand=s['quantity'], as_of=s['as_of'])
            if r and s: row['difference'] = s['quantity'] - row['expected']
            row['status'] = ('no roll-forward' if not r else 'no stock figure' if not s else 'balances' if abs(row['difference']) < 1e-6 else 'does not balance')
            if r and r['adjustment_qty']: row['note'] = 'manual adjustment'
            rows.append(row)
        n_r = sum(1 for x in rows if 'opening' in x)
        self.check('sales lines match the roll-forward sold quantity', mism['sold'] == 0, f"{n_r - mism['sold']} of {n_r} items")
        self.check('purchase lines match the roll-forward purchased quantity', mism['bought'] == 0, f"{n_r - mism['bought']} of {n_r} items")
        bal = Counter(x['status'] for x in rows)
        self.check('books consistency: stock on hand = opening + purchased - sold + adjusted', bal['does not balance'] == 0, ', '.join(f'{v} {k}' for k, v in bal.items()))
        return rows

    # ------------------------------------------------------------ features
    def has(self, need):
        if need in self.shop and need not in ('features', 'recipe', 'file_label'): return bool(self.data[need])
        if need.startswith('file_label.'): return need.split('.', 1)[1] in self.recipe['file_label']
        m = re.match(r'([\w.]+)\s*(!=|=)\s*(\w+)', need)
        if m:
            k, op, val = m.groups()
            if k == 'stock.count_type': present = any(s.get('count_type') == val for s in self.data['stock'])
            else: present = (self.found.get(k) == val)
            return present if op == '=' else (self.found.get(k) is True)
        return self.found.get(need) is True

    def features(self):
        out = []
        for name, f in self.shop['features'].items():
            missing = [n for n in f['needs'] if not self.has(n)]
            if missing and 'or' in f and all(self.has(n) for n in f['or']): missing = []
            out.append(dict(feature=name, status='locked' if missing else 'unlocked', needs=', '.join(missing)))
        return out

    # ------------------------------------------------------------ write
    def write(self, name, rows, fields=None):
        path = os.path.join(self.out, name); os.makedirs(os.path.dirname(path), exist_ok=True)
        fields = fields or list(dict.fromkeys(k for r in rows for k in r if not k.startswith('_')))
        with open(path, 'w', newline='') as f:
            w = csv.DictWriter(f, fieldnames=fields, extrasaction='ignore'); w.writeheader(); w.writerows(rows)

    def write_part(self, part, fields):
        """A part with no file gets no csv. An empty one would read as "this shop has none" and clear what was loaded before."""
        path = os.path.join(self.out, f'{part}.csv')
        if part in self.sent: self.write(f'{part}.csv', self.data[part], fields)
        elif os.path.exists(path): os.remove(path)          # left by an earlier run into the same folder

    def run(self):
        self.load()
        whole = {'items', *TIMED} <= self.sent
        recon = self.reconcile() if whole else []      # the parts can only be held against each other when all are here
        feats = self.features()
        self.write_part('items', ['item_code', 'item_name', 'item_kind', 'category', 'unit', 'selling_price'])
        self.write('item_names.csv', [dict(name_seen=k, item_code=v[0], matched_by=v[1]) for k, v in sorted(self.names.items())])
        self.write_part('sales', ['date', 'document_no', 'item', 'item_name_seen', 'line_type', 'quantity', 'unit_written', 'amount', 'amount_includes_ppn', 'business', 'channel', 'currency', '_file', '_row'])
        self.write_part('purchases', ['date', 'document_no', 'item', 'item_name_seen', 'line_type', 'quantity', 'unit_written', 'supplier', 'business', '_file', '_row'])
        self.write_part('stock', ['item', 'quantity', 'as_of', 'count_type', '_file', '_row'])
        self.write_part('stock_rollforward', ['item', 'period_from', 'period_to', 'opening_qty', 'purchased_qty', 'sold_qty', 'adjustment_qty', 'closing_qty', '_file', '_row'])
        if 'purchases' in self.sent: self.write('internal/purchase_costs.csv', [dict(document_no=p.get('document_no'), item=p['item'], unit_cost=p.get('_unit_cost')) for p in self.data['purchases']])
        if 'stock_rollforward' in self.sent: self.write('internal/stock_value.csv', self.data['stock_rollforward'], ['item', 'period_to', 'opening_value', 'closing_value'])
        self.write('source_files.csv', self.files)
        self.write('covers.csv', [dict(section=s, first=a, last=b) for s, days in self.covers.items() for a, b in days], ['section', 'first', 'last'])
        self.write('issues.csv', self.issues, ['file', 'row', 'rule', 'severity', 'detail'])
        self.write('unmatched.csv', [dict(section=s, item=i, rows=n) for (s, i), n in self.lost.most_common()], ['section', 'item', 'rows'])
        self.write('checks.csv', self.checks, ['check', 'status', 'detail'])
        self.write('reconciliation.csv', recon)
        self.write('features.csv', feats, ['feature', 'status', 'needs'])
        draft = '' if self.recipe.get('approved_by') else '  (recipe not approved yet: outputs are a draft)'
        print(f"recipe: {self.recipe['retailer']}{draft}")
        for f in self.files: print(f"  file {f['file']}: used={f['used']}", f"loaded={f.get('rows_loaded')} rejected={f.get('rows_rejected')}" if f['used'] == 'yes' else f"({f['reason']})")
        print('records:', {k: len(v) for k, v in self.data.items()})
        print('issues:', dict(Counter((i['severity'], i['rule']) for i in self.issues)))
        for c in self.checks: print(f"  [{c['status']}] {c['check']}: {c['detail']}")
        if not whole:
            print('not in this folder:', ', '.join(p for p in ('items', *TIMED) if p not in self.sent), '(the cross-checks between parts need all five)')
            return
        print('features unlocked:', [f['feature'] for f in feats if f['status'] == 'unlocked'])
        for f in feats:
            if f['status'] == 'locked': print(f"  locked: {f['feature']}  needs: {f['needs']}")


if __name__ == '__main__':
    shop, recipe, src, out = sys.argv[1:5]
    known = list(csv.DictReader(open(sys.argv[5], newline='', encoding='utf-8'))) if len(sys.argv) > 5 else []
    Run(yaml.safe_load(open(shop)), yaml.safe_load(open(recipe)), src, out, known).run()
