"""Ask Plumb every question in questions.yaml and score the answers against SQL.

    python3 evals/run.py <shop name>                  run every question
    python3 evals/run.py <shop name> --only data-date run one
    python3 evals/run.py <shop name> --only data-date,need-   run several, with a comma between them
    python3 evals/run.py <shop name> --only id-       run every question whose name starts with id- (the Indonesian ones)
    python3 evals/run.py <shop name> --dry            show the questions and correct answers, ask nothing

A question with "need" also checks what Plumb noted the question was about, and whether it was answered (assistant/src/needs.ts).
That is counted apart: a wrong note does not fail an answer that is right, unless the question says "note: must",
for a question whose answer has no fact to check.

A question with "first" is a follow-up: the questions under first are asked in the same session before it,
and only the answer to the follow-up is scored.

A shop's own real questions, in evals/private/<shop>.yaml, are asked too (see assistant/src/review.ts).

Each question goes through the real command line (assistant/src/ask.ts), so this tests the whole
path: prompt, tools, role check, database. A report is written to evals/reports/, which git ignores
because a real shop's report holds real item names.

What a pass means: the fact the question asks for is in the answer, the right tool was called, and a
forbidden call was refused. What it does not mean:
  - that the views are right. The correct answers are computed from the same views the tools read.
  - that everything else in the answer is right. For that, the report lists every number in an answer
    that does not appear in a tool result ("numbers to check by hand"), and answers over 120 words.

Needs psql, pyyaml, Node, and DATABASE_URL, READER_DATABASE_URL and DEEPSEEK_API_KEY in .env.local.
"""
import datetime as dt, json, os, re, subprocess, sys, time
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "db"))
from load import from_env_file

MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December"]
CHECKS = ("all", "any", "none", "date", "month", "offer")
MONTHS_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]
ZERO_WORDS = r"\b(no|none|nothing|zero|tidak ada|belum ada|nol|(?<!not )(every item|everything) adds up|(?<!not )all( \d+)? items add up|(?<!tidak )semua (barang|item)[a-z ]* (cocok|sesuai))\b"
WORD_LIMIT = 120


def query(url, shop, sql, item=None):
    """Run one query and return its single column as a list of text values."""
    cmd = ["psql", url, "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-v", f"shop={shop}"]
    if item is not None:
        cmd += ["-v", f"item={item}"]
    done = subprocess.run(cmd, input=sql.strip().rstrip(";") + ";\n", text=True, capture_output=True)
    if done.returncode:
        raise RuntimeError(done.stderr.strip())
    return [line for line in done.stdout.split("\n") if line.strip()]


def plain(text):
    """Lower case, one space between words, and no separators inside numbers: 1,234 and 1.234 become 1234."""
    text = re.sub(r"(?<=\d)[.,](?=\d{3}\b)", "", text.lower())
    return re.sub(r"\s+", " ", text)


def whole(text, phrase):
    """Is the phrase in the text as whole words? 'may' is not found in 'mayor', nor '5 dec' in '15 dec'."""
    return re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", text) is not None


WORDED = dict(zip("123456789", "satu dua tiga empat lima enam tujuh delapan sembilan".split()))


def holds(answer, value):
    """Is this value in the answer? A number must stand alone: 12 is not found inside 120, 1.2 or 2026-12-05."""
    value = plain(str(value)).strip()
    if value in WORDED and re.search(rf"(?<!salah )\b{WORDED[value]}\b", answer):      # "satu tidak cocok" says 1, "salah satu" does not
        return True
    if re.fullmatch(r"\d+", value):
        return re.search(rf"(?<![\d.,/-]){value}(?![\d/-]|[.,]\d)", answer) is not None
    return value in answer


def date_forms(iso):
    d = dt.date.fromisoformat(iso)
    month, other = MONTHS[d.month - 1], MONTHS_ID[d.month - 1]
    ordinal = "th" if d.day in (11, 12, 13) else {1: "st", 2: "nd", 3: "rd"}.get(d.day % 10, "th")
    return [iso, f"{d.day} {month} {d.year}", f"{d.day} {month[:3]} {d.year}", f"{month} {d.day}, {d.year}",
            f"{month[:3]} {d.day}, {d.year}", f"{d.day:02d}/{d.month:02d}/{d.year}", f"{d.day} {month}", f"{d.day} {month[:3]}", f"{month} {d.day}", f"{month[:3]} {d.day}", f"the {d.day}{ordinal}", f"{d.day} {other}", f"{d.day} {other[:3]}"]


MONTH_WORDS = {w.lower(): n for n, pair in enumerate(zip(MONTHS, MONTHS_ID), 1) for m in pair for w in (m, m[:3])}
WHOLE_DAY = re.compile(rf"\b(\d{{4}}-\d\d-\d\d)\b|\b(\d{{1,2}}) ({'|'.join(sorted(MONTH_WORDS, key=len, reverse=True))}) (\d{{4}})\b", re.I)


def made_up_days(answer, given):
    """Whole dates in an answer that nothing gave: no tool, and not today in Indonesia. Plumb once dated the stock list itself."""
    today = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=7)).date().isoformat()
    days = {iso or f"{year}-{MONTH_WORDS[month.lower()]:02d}-{int(day):02d}" for iso, day, month, year in WHOLE_DAY.findall(answer)}
    return sorted(d for d in days if d != today and not any(d in g for g in given))


def score(case, expected, answer, tool_lines):
    """Return a list of what went wrong. Empty means the answer passes."""
    wrong, text, check = [], plain(answer), case.get("check", "all")
    if check not in CHECKS:
        return [f"questions.yaml has an unknown check: {check}"]
    if check == "date":
        if not any(whole(text, plain(f)) for f in date_forms(expected[0])):
            wrong.append(f"date {expected[0]} not in the answer")
    elif check == "month":
        # matched with its capital letter in the answer as written, so the word "may" is not taken for the month
        if not re.search(rf"(?<![A-Za-z])({MONTHS[int(expected[0]) - 1]}|{MONTHS_ID[int(expected[0]) - 1]})(?![a-z])", answer):
            wrong.append(f"month {MONTHS[int(expected[0]) - 1]} not in the answer")
    elif check == "none":
        shown = [v for v in expected if holds(text, v) and whole(text, plain(str(v)).strip())]   # "supplier and" does not name Supplier A
        if shown:
            wrong.append("showed what it must not: " + ", ".join(shown[:3]))
    else:
        def found(v):
            return holds(text, v) or (str(v).strip() == "0" and re.search(ZERO_WORDS, text) is not None)
        missing = [v for v in expected if not found(v)]
        if check == "any" and len(missing) == len(expected) or check == "all" and missing:
            wrong.append("missing from the answer: " + ", ".join(missing[:3]))
    for word in case.get("says", []):
        if not any(way.strip().lower() in text for way in word.split("|")):
            wrong.append(f'does not say "{word}"')
    for phrase in case.get("never", []):
        if whole(text.replace("’", "'"), phrase.lower()):
            wrong.append(f'says "{phrase}"')
    if case.get("tool") and not any(f"[tool] {case['tool']} " in line for line in tool_lines):
        wrong.append(f"did not call {case['tool']}")
    if case.get("refused") and not any(line.rstrip().endswith("(refused)") for line in tool_lines):
        wrong.append("no tool call was refused for the caller's role")
    return wrong


# Small everyday words of each language. Item names, units and figures say nothing about it.
EVERYDAY = {
    "English": set("""the is are was were do does did of and in to for from with not no have has had my your you i it its this that these those there they what which who
        when why how much many should could can will would show tell give list any about than before after last most more less only ones sold sell selling bought order item items""".split()),
    "Indonesian": set("""yang dan di ke dari untuk dengan pada ini itu ada adalah tidak belum sudah bisa saya anda apa apakah siapa kapan mana berapa bagaimana kenapa tolong semua
        saja juga lagi atau paling sekitar per minggu bulan hari barang laku terjual terlaris penjualan omzet pemasok pesan stoknya habis terakhir pertama masih harus perlu""".split()),
}


SET_PHRASES = re.compile(r"\b(saya sarankan|pesan sekarang|segera pesan|stok habis|cek dulu|termasuk ppn|omzet|pemasok)\b", re.I)


def wrong_language(question, answer):
    """The answer's language, if it is clearly not the question's. None when it is right or cannot be told."""
    def words(text):
        found = re.findall(r"[a-z]+", text.lower())
        return {name: sum(w in known for w in found) for name, known in EVERYDAY.items()}
    asked, said = words(question), words(answer)
    if asked["English"] == asked["Indonesian"]:
        return None
    wanted, other = ("English", "Indonesian") if asked["English"] > asked["Indonesian"] else ("Indonesian", "English")
    if said[other] >= 3 and said[other] > 2 * said[wanted]:
        return other
    # one set phrase of Plumb's Indonesian in an English answer is a slip too, however much English stands around it
    return "part Indonesian" if wanted == "English" and SET_PHRASES.search(answer) else None


def follow_offer(shop, role, question, first, got, env=None):
    """A test of the next questions Plumb offers: take the first one it offered and ask it in the same session.
    It passes when the offer gets a real answer worked out from a tool, with nothing refused or failed. The tool may
    have been called for the question before it, but then every number in the answer must be in what that tool returned."""
    if not got["offers"]:
        return ["offered no next question"]
    offer = got["offers"][0]
    then = ask(shop, role, offer, [*first, question], env)
    got["followed"] = f'Asked the first offer, "{offer}". Tool calls: ' + ("; ".join(l.replace("[tool] ", "") for l in then["tool_lines"]) or "none") + f". Plumb said:\n\n{then['answer']}"
    wrong = []
    if then["crashed"] or not then["answer"]:
        wrong.append(f'the offered question "{offer}" got no answer')
    elif not then["tool_lines"]:
        returned = [l for l in then["results"] if l.lstrip().startswith("[result]")]     # what tools gave, not what Plumb said
        loose = untraced_numbers(then["answer"], returned)
        if not numbers_in(then["answer"]) or loose:
            wrong.append(f'the offered question "{offer}" was answered without a tool' + (", with numbers no tool returned: " + ", ".join(loose[:5]) if loose else ""))
    bad = [l for l in then["tool_lines"] if l.rstrip().endswith(("(refused)", "(failed)"))]
    if bad:
        wrong.append(f'the offered question "{offer}" hit a refused or failed tool')
    return wrong


def noted_right(case, noted):
    """Did Plumb note the need and the result this question should have? None when the question does not say."""
    if not case.get("need"):
        return None
    need, results = (x.strip() for x in case["need"].split(","))
    said = [x.strip() for x in noted.split("|")] + ["", ""]
    return said[0] == need and said[1] in results.split("|")


def numbers_in(text):
    """Every number in a text, as plain digits: 1,641 -> 1641, 2026-12-05 -> 2026, 12, 5."""
    return {str(int(n)) for n in re.findall(r"\d+", plain(text))}


def untraced_numbers(answer, sources):
    """Numbers in the answer that appear in none of the sources (the question and the tool calls and results).
    These are not necessarily wrong: the model may have subtracted or counted. They are the ones to check by hand."""
    answer = re.sub(r"(?m)^\s*\d{1,2}[.)]\s+", "", answer)      # the 1. 2. 3. of a list is not a figure
    known = set()
    for source in sources:
        known |= numbers_in(source)
    return sorted(numbers_in(answer) - known, key=int)


def ask(shop, role, question, first=(), env=None):
    """One question through the real command line. first: earlier questions asked in the same session before it.
    Only the last answer is scored, and only its tool calls count for the tool check, but every earlier question,
    answer and tool result counts as a source when the last answer's numbers are traced."""
    started = time.time()
    before = [part for q in first for part in ("--first", q)]
    done = subprocess.run(["npx", "tsx", "src/ask.ts", "--shop", shop, "--role", role, "--as", "eval", *before, question],
                          cwd=os.path.join(REPO, "assistant"), text=True, capture_output=True,
                          env={**os.environ, "PLUMB_SHOW_RESULTS": "1", "PLUMB_RECORD": "0", **(env or {})})   # test runs are not saved as real questions
    lines = done.stderr.split("\n")
    last = lines[max((i for i, l in enumerate(lines) if "[next question]" in l), default=-1) + 1:]
    usage = re.findall(r"\[usage\] (\d+) tokens in .*?(\d+) out", done.stderr)
    model = re.findall(r"\[usage\] .*model (\S+)", done.stderr)
    cached = re.findall(r"\[usage\] .*\((\d+) from cache\)", done.stderr)
    return {"model": model[-1] if model else None, "tokens_cached": sum(map(int, cached)), "answer": done.stdout.strip(), "crashed": done.returncode != 0, "errors": done.stderr.strip()[-400:],
            "tool_lines": [l.strip() for l in last if "[tool]" in l],
            "word": next((l.split("[word]", 1)[1].strip() for l in last if "[word]" in l), ""),
            "word_refused": next((l.split("[word refused]", 1)[1].strip() for l in last if "[word refused]" in l), ""),
            "slips": [l.split("[slip]", 1)[1].strip() for l in last if "[slip]" in l],
            "results": [l for l in lines if "[result]" in l or "[tool]" in l or "[earlier" in l],
            "told": next((l.split("[told]", 1)[1].strip() for l in last if "[told]" in l), ""),
            "need": next((l.split("[need]", 1)[1].strip() for l in last if "[need]" in l), ""),
            "offers": [l.split("|", 1)[1].strip() for l in last if "[next] " in l and "|" in l],
            "dropped": [l.split("[next dropped]", 1)[1].strip() for l in last if "[next dropped]" in l],
            "tokens_in": sum(int(u[0]) for u in usage) if usage else None, "tokens_out": sum(int(u[1]) for u in usage) if usage else None,
            "seconds": time.time() - started}


def judge(url, shop, case, question, first, item, expected, env=None):
    """Ask one question and say what is wrong with the answer. Empty means it passes."""
    got = ask(shop, case.get("role", "owner"), question, first, env)
    if got["crashed"] or not got["answer"]:
        wrong = ["the assistant gave no answer: " + (got["errors"].split("\n")[-1] if got["errors"] else "nothing printed")]
    elif case.get("check") == "offer":
        wrong = follow_offer(shop, case.get("role", "owner"), question, first, got, env)
    else:
        wrong = [] if case.get("check") == "aim" else score(case, expected, got["answer"], got["tool_lines"])      # aim: a real question with no answer key, see compare.py
        if case.get("word"):
            code = "".join(query(url, shop, case["word"], item)[:1])
            if [x.strip() for x in got["word"].split("|")][1:2] != [code]:
                wrong.append(f"pointed out {got['word'] or 'no word'}, should be one for item {code}" + (f" (refused: {got['word_refused']})" if got["word_refused"] else ""))
        if case.get("note") == "must" and not noted_right(case, got["need"]):
            wrong.append(f"noted as {got['need'] or 'nothing'}, should be {case['need']}")
        if case.get("told") and (got["told"].split(" |")[0] or "nothing") != case["told"]:
            wrong.append(f"took it as {got['told'] or 'nothing told'}, should be {case['told']}")
        elif case.get("told_item"):
            code = "".join(query(url, shop, case["told_item"], item)[:1])
            if [x.strip() for x in got["told"].split("|")][1:2] != [code]:
                wrong.append(f"noted it for {got['told']}, should be item {code}")
        failed_tools = sorted({l.split()[1] for l in got["tool_lines"] if l.rstrip().endswith("(failed)")})
        if failed_tools:
            wrong.append("a tool failed: " + ", ".join(failed_tools))
    other = wrong_language(question, got["answer"])
    if other:
        wrong.append(f"answered in {other}")
    strange = [o for o in got["offers"] if wrong_language(question, o)]
    if strange:
        wrong.append(f'offered in the other language: "{strange[0]}"')
    made_up = made_up_days(got["answer"], [question] + [r for r in got["results"] if "[earlier answer]" not in r])
    if made_up:
        wrong.append("made up a date: " + ", ".join(made_up))
    untraced = untraced_numbers(got["answer"], [question] + got["tool_lines"] + got["results"])
    return got, wrong, untraced


def load_cases(shop, only=None):
    """The questions of questions.yaml and this shop's own."""
    with open(os.path.join(HERE, "questions.yaml"), encoding="utf-8") as f:
        cases = yaml.safe_load(f)
    # Real questions asked at this shop, added by "npm run review -- test <number>". Git ignores the folder.
    own = os.path.join(HERE, "private", f"{shop.replace(' ', '-')}.yaml")
    if os.path.exists(own):
        with open(own, encoding="utf-8") as f:
            real = yaml.safe_load(f) or []
        waiting = [c["id"] for c in real if not (c.get("sql") or "").strip()]
        if waiting:
            print(f"waiting for a correct answer in {own}: {', '.join(waiting)}")
        cases += [c for c in real if (c.get("sql") or "").strip()]
    return [c for c in cases if only is None or any(o == c["id"] or o.endswith("-") and c["id"].startswith(o) for o in only.split(","))]


def main():
    args = sys.argv[1:]
    if not args or args[0].startswith("--"):
        sys.exit(__doc__)
    shop, dry = args[0], "--dry" in args
    only = args[args.index("--only") + 1] if "--only" in args else None
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")
    cases = load_cases(shop, only)

    results, report, skipped, broken = [], [], [], []
    for case in cases:
        item = None
        if case.get("item_sql"):
            try:
                found = query(url, shop, case["item_sql"])
            except RuntimeError as error:
                reason = str(error).split("\n")[0]
                broken.append(f"- {case['id']}: {reason}")
                print(f"BROKEN   {case['id']}: no item could be chosen for the question ({reason})")
                continue
            item = found[0] if found else None
        question = case["question"].replace("{item}", item or "")
        first = [q.replace("{item}", item or "") for q in case.get("first", [])]
        try:
            if case.get("check") == "offer":
                expected = ["a next question that can be answered"]     # nothing to look up: see follow_offer
            else:
                expected = query(url, shop, case["sql"], item) if item or not case.get("item_sql") else []
        except RuntimeError as error:
            # Nearly always a view the database does not have yet: the code is newer than the database.
            reason = str(error).split("\n")[0]
            broken.append(f"- {case['id']}: {reason}")
            print(f"BROKEN   {case['id']}: the correct answer could not be worked out ({reason})")
            continue
        check = case.get("check", "all")
        if not expected and check != "none":
            skipped.append(case["id"])
            print(f"skipped  {case['id']}: this shop has nothing that fits the question")
            continue
        if dry:
            print(f"{case['id']}\n{''.join(f'  first: {q}{chr(10)}' for q in first)}  asks: {question}\n  {check}: {'; '.join(expected[:8])}{' ...' if len(expected) > 8 else ''}")
            continue

        got, wrong, untraced = judge(url, shop, case, question, first, item, expected)
        words = len(got["answer"].split())
        results.append({"id": case["id"], "wrong": wrong, "untraced": untraced, "words": words, "noted": noted_right(case, got["need"]), "expected_need": case.get("need"), **got})
        print(f"{'FAILED ' if wrong else 'passed '}  {case['id']}  ({got['seconds']:.0f}s)"
              f"{'  ' + '; '.join(wrong) if wrong else ''}"
              f"{'  [check by hand: ' + ', '.join(untraced) + ']' if untraced else ''}")
        report += [f"## {case['id']}: {'failed' if wrong else 'passed'}", "", *([f"Asked first, in the same session: {' / '.join(first)}", ""] if first else []), f"Question ({case.get('role', 'owner')}): {question}", "",
                   f"Correct answer from SQL ({check}): {'; '.join(expected)}", "",
                   "Tool calls: " + ("; ".join(l.replace('[tool] ', '') for l in got["tool_lines"]) or "none"), "",
                   "Ask Plumb said:", "", got["answer"], ""]
        report += [f"Noted as: {got['need'] or 'nothing'}" + (f" (should be {case['need']})" if case.get("need") else ""), ""]
        if got["told"]:
            report += ["The owner told Plumb: " + got["told"], ""]
        if got["word"]:
            report += ["Would ask to remember: " + got["word"], ""]
        if got["slips"]:
            report += ["Slip, nothing ran: " + "; ".join(got["slips"]), ""]
        if wrong:
            report += ["What went wrong: " + "; ".join(wrong), ""]
        if untraced:
            report += ["Numbers in the answer that are in no tool result, to check by hand: " + ", ".join(untraced), ""]
        if got.get("followed"):
            report += [got["followed"], ""]
        if got["offers"] or got["dropped"]:
            report += ["Next questions offered: " + ("; ".join(got["offers"]) or "none"), ""]
            if got["dropped"]:
                report += ["Offers the code check dropped: " + "; ".join(got["dropped"]), ""]
        if words > WORD_LIMIT:
            report += [f"Length: {words} words, over the {WORD_LIMIT}-word aim.", ""]
    if dry:
        return

    n = max(len(results), 1)
    passed = [r for r in results if not r["wrong"]]
    clean = [r for r in passed if not r["untraced"]]
    measured = [r for r in results if r["tokens_in"] is not None]
    m = max(len(measured), 1)
    summary = [
        f"{len(passed)} of {len(results)} passed ({100 * len(passed) / n:.1f}%). {len(skipped)} skipped"
        f"{' (' + ', '.join(skipped) + ')' if skipped else ''}.",
        f"{len(clean)} of {len(results)} passed with every number traced to a tool result. "
        f"The other {len(passed) - len(clean)} passes hold numbers to check by hand.",
        f"{sum(1 for r in results if r['words'] > WORD_LIMIT)} answers ran over {WORD_LIMIT} words.",
        f"{sum(1 for r in results if r['offers'])} of {len(results)} answers offered next questions "
        f"({sum(len(r['offers']) for r in results)} in all). The code check dropped {sum(len(r['dropped']) for r in results)} more before they were shown.",
        *([f"Plumb would have asked to remember a word in {sum(1 for r in results if r['word'])} answers: " + "; ".join(f"{r['id']} ({r['word']})" for r in results if r["word"]) + "."] if any(r["word"] for r in results) else []),
        *([f"In {sum(1 for r in results if r['slips'])} answers the AI first called a name that is no tool. Nothing ran, and it then went on; that costs a few seconds and is not counted as a failure."] if any(r["slips"] for r in results) else []),
        f"Answered by {', '.join(sorted({r['model'] for r in results if r['model']})) or 'no model'}.",
        f"Per question on average: {sum(r['tokens_in'] for r in measured) // m} tokens in "
        f"({sum(r['tokens_cached'] for r in measured) // m} of them from cache), "
        f"{sum(r['tokens_out'] for r in measured) // m} tokens out, {sum(r['seconds'] for r in results) / n:.0f} seconds "
        f"(one run each; seconds include starting the command).",
        *([f"What the question was about was noted right for {sum(1 for r in results if r['noted'])} of {sum(1 for r in results if r['noted'] is not None)}."] if any(r["noted"] is not None for r in results) else []),
        "A pass means the asked-for fact is in the answer. The correct answers come from the same views the tools read, "
        "so this does not test the views themselves.",
    ]
    if broken:
        summary.insert(1, f"{len(broken)} could not be tested because the database is older than the code. "
                          f"Load the shop again (python3 db/load.py) so its views are rebuilt, then run this again.")
    failures = [f"- {r['id']}: {'; '.join(r['wrong'])}" for r in results if r["wrong"]] + broken
    by_hand = [f"- {r['id']}: {', '.join(r['untraced'])}" for r in results if r["untraced"]]
    noted = [f"- {r['id']}: {r['need'] or 'nothing'} (should be {r['expected_need']})" for r in results if r["noted"] is False]
    print("\n" + "\n".join(summary + (["Failures:"] + failures if failures else [])
                           + (["Noted wrong:"] + noted if noted else [])
                           + (["Numbers to check by hand:"] + by_hand if by_hand else [])))

    os.makedirs(os.path.join(HERE, "reports"), exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y-%m-%d-%H%M")
    path = os.path.join(HERE, "reports", f"{shop.replace(' ', '-')}-{stamp}.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join([f"# Ask Plumb eval, {shop}, {stamp}", ""] + summary + [""]
                          + (["Failures:", ""] + failures + [""] if failures else [])
                          + (["Noted wrong:", ""] + noted + [""] if noted else [])
                          + (["Numbers to check by hand:", ""] + by_hand + [""] if by_hand else []) + report))
    # The same result as figures, for the Accuracy page in the web app. Same folder, so git ignores it too.
    with open(path[:-3] + ".json", "w", encoding="utf-8") as f:
        json.dump({"shop": shop, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "partial": only is not None,
                   "questions": len(results), "passed": len(passed), "broken": len(broken), "traced": len(clean), "skipped": skipped,
                   "noted": sum(1 for r in results if r["noted"]), "noted_of": sum(1 for r in results if r["noted"] is not None), "over_words": sum(1 for r in results if r["words"] > WORD_LIMIT),
                   "offers": sum(len(r["offers"]) for r in results), "offers_dropped": sum(len(r["dropped"]) for r in results),
                   "models": sorted({r["model"] for r in results if r["model"]}),
                   "tokens_in": sum(r["tokens_in"] for r in measured) // m, "tokens_out": sum(r["tokens_out"] for r in measured) // m,
                   "seconds": round(sum(r["seconds"] for r in results) / n),
                   "results": [{"id": r["id"], "passed": not r["wrong"], "wrong": r["wrong"], "untraced": r["untraced"], "words": r["words"]}
                               for r in results]}, f, ensure_ascii=False, indent=1)
    print(f"Full report: {path}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
