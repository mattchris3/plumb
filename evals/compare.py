"""Try a waiting change to how Plumb talks: every test question, with and without it, compared one by one.

    python3 evals/compare.py                              list the changes that wait
    python3 evals/compare.py <change> "<shop name>"       try one (the changes are in assistant/playbook/changes)
    python3 evals/compare.py <change> "<shop name>" --quick   only the questions it is meant to help. A first look:
                                                          it does not count as the test

The same fixed checks as run.py decide, never an AI's opinion. The AI does not answer the same way twice, so when a
question comes out right on one side and wrong on the other, both sides are asked two more times and the best of three
counts. One question that was right and is now wrong stops the change, whatever the others gained. A question that is right on both
sides is asked once each, so a change that spoils an answer only now and then can slip through.

The result goes to the Accuracy page, where a person says yes or no. Nothing is changed here.
It asks each question at least twice, four at a time. Needs what run.py needs.

A word for a column in files is tried without any AI, in under a minute: on the reports of three made-up shops (evals/columns.py)
it is put on every column in turn, also where it does not belong, and Plumb reads them with and without the word.
"""
import atexit, datetime as dt, json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from run import HERE, REPO, judge, load_cases, query
from load import from_env_file

CHANGES = os.path.join(REPO, "assistant", "playbook", "changes")
OWN = os.path.join(HERE, "private", "changes")      # Plumb's own suggestions, each for one shop


def waiting():
    found = []
    for folder in (CHANGES, OWN):
        for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
            if name.endswith(".json"):
                with open(os.path.join(folder, name), encoding="utf-8") as f:
                    found.append(json.load(f))
    return [c for c in found if not c.get("decided")]


def meets(aim, got):
    """Does this answer do what the change is for? A wrong answer never does, however short it is."""
    short = not aim.get("most_words") or 0 < len(got["answer"].split()) <= aim["most_words"]
    offered = not aim.get("offers") or any(re.search(rf"\b({aim['offers']})\b", o, re.I) for o in got["offers"])
    # Plumb's own note says whether it was whole, but only an answer that looked something up can count.
    answered = not aim.get("answered") or [x.strip() for x in got["need"].split("|")][1:2] == ["answered"] and any(not l.rstrip().endswith(("(refused)", "(failed)")) for l in got["tool_lines"])
    return short and offered and answered and not got["wrong"]


def middle(tries, good):
    """The verdict of most tries, and one try that shows it."""
    most = sum(map(good, tries)) * 2 > len(tries)
    return most, next(t for t in tries if good(t) == most)


def try_column_word(name, shop, change, stamp, folder, path):
    import columns
    from layout_learner import learned_words
    word, means = re.fullmatch(r"- (.+) = (\w+)", change["line"]).groups()
    print(f"Trying '{word}' = {means} on the made-up shops. No AI is asked.", flush=True)
    aimed, elsewhere = columns.try_word(word, means, *(learned_words(os.path.join(folder, side, "column-words.md")) for side in ("before", "after")))
    if not aimed: sys.exit(f"No made-up report has a column for {means}, so this word cannot be tried.")
    row = lambda where, is_, was, now: {"id": "column", "question": where, "before": was, "after": now, "wrong": [] if now == is_ else [f"should be {is_ or 'left open'}, not {now or 'left open'}"]}
    broke = [row(f"{t['where']}: '{h}'", is_, was, now) for t in aimed + elsewhere for h, is_, was, now in t["lost"]]
    right = lambda side: sum(t[side] == means for t in aimed)
    result = {"id": name, "shop": shop, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "model": None, "print": stamp, "questions": len(aimed), "before": right("before"), "after": right("after"),
              "elsewhere": len(elsewhere), "asked": sum(t["after"] == means for t in elsewhere), "broke": broke, "fixed": [], "words": {"before": 0, "after": 0}, "loose": {"before": 0, "after": 0}, "skipped": [],
              "aim": [{**row(t["where"], means, t["before"], t["after"]), "met_before": t["before"] == means, "met_after": t["after"] == means, "words_before": 0, "words_after": 0} for t in aimed]}
    print(f"On a column that does mean {means}: recognised {result['before']} of {len(aimed)} times without the word, {result['after']} with it.")
    print(f"On a column that means something else: {len(elsewhere)} times. Plumb asked 'is this {means}?' {result['asked']} times. Went wrong: {len(broke)}.")
    for b in broke[:10]: print(f"  {b['question']} was {b['before'] or 'left open'}, now {b['after'] or 'left open'}")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print("Now open Accuracy in the web app to say yes or no.")


def main():
    words = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(words) != 2:
        print(__doc__)
        print("Waiting:", *[f"  {c['id']}: {c['line'] or 'takes out: ' + c['was']}" for c in waiting()] or ["  none"], sep="\n")
        return
    name, shop, quick = *words, "--quick" in sys.argv
    change = next((c for c in waiting() if c["id"] == name and c.get("shop", shop) == shop), None)
    other = next((c for c in waiting() if c["id"] == name), None)
    if other and not change:
        sys.exit(f'This one came from the questions of "{other["shop"]}", so try it there: python3 evals/compare.py {name} "{other["shop"]}"')
    if not change:
        sys.exit(f'No change called "{name}" is waiting. Waiting: {", ".join(c["id"] for c in waiting()) or "none"}')
    folder = tempfile.mkdtemp(prefix="plumb-change-")
    atexit.register(shutil.rmtree, folder, True)
    made = subprocess.run(["npx", "tsx", "src/trychange.ts", name, folder, shop], cwd=os.path.join(REPO, "assistant"), text=True, capture_output=True)
    if made.returncode:
        sys.exit(made.stderr.strip())
    stamp = json.loads(made.stdout.strip().split("\n")[-1])["print"]
    path = os.path.join(HERE, "reports", f"change-{name}-{re.sub(r'[^a-zA-Z0-9]+', '-', shop)}.json")
    if not quick and os.path.exists(path):
        os.remove(path)      # the test before this one no longer counts, however this one ends
    if change["part"] == "columnWords":
        return try_column_word(name, shop, change, stamp, folder, path)
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")
    aim = change["aim"]
    asks = aim.get("ask", [])      # real questions this suggestion came from: nobody wrote their right answer down, so only the aim is measured
    cases = [c for c in load_cases(shop) if not quick or c["id"] in aim["questions"]] + [{**a, "check": "aim"} for a in asks]
    lost = set(aim["questions"]) - {c["id"] for c in cases}
    if lost:
        sys.exit(f"questions.yaml has no question called {', '.join(sorted(lost))}")

    def one(case):
        item = (query(url, shop, case["item_sql"]) or [None])[0] if case.get("item_sql") else None
        if case.get("item_sql") and not item:
            expected = []
        elif case.get("check") in ("offer", "aim"):
            expected = ["a next question that can be answered"]
        else:
            expected = query(url, shop, case["sql"], item)
        if not expected and (case.get("check") != "none" or case.get("item_sql") and not item):
            print(f"skipped  {case['id']}: this shop has nothing that fits the question", flush=True)
            return None
        question = case["question"].replace("{item}", item or "")
        first = [q.replace("{item}", item or "") for q in case.get("first", [])]
        sides = {"before": [], "after": []}

        def again():
            for side, tries in sides.items():
                for _ in range(2):      # an answer that never came says nothing about the change: ask once more
                    got, wrong, loose = judge(url, shop, case, question, first, item, expected, {"PLUMB_PLAYBOOK": os.path.join(folder, side)})
                    if not got["crashed"] and got["answer"]:
                        break
                else:
                    raise RuntimeError(f"{case['id']}: the AI gave no answer twice ({(got['errors'] or 'nothing printed').splitlines()[-1]})")
                tries.append({**got, "wrong": wrong, "loose": loose})
        right = lambda t: not t["wrong"]
        again()
        aimed = case["id"] in aim["questions"] or case.get("check") == "aim"
        if aimed or right(sides["before"][0]) != right(sides["after"][0]):
            again(); again()
        (was, b), (now, a) = (middle(sides[s], right) for s in ("before", "after"))
        row = {"id": case["id"], "question": question, "before": b["answer"], "after": a["answer"], "wrong": a["wrong"] or b["wrong"], "was": was, "now": now, "scored": case.get("check") != "aim",
               "words": [len(b["answer"].split()), len(a["answer"].split())], "loose": [len(b["loose"]), len(a["loose"])]}
        if aimed:
            (met_b, b), (met_a, a) = (middle(sides[s], lambda t: meets(aim, t)) for s in ("before", "after"))
            row["aim"] = {"id": case["id"], "question": question, "before": b["answer"], "after": a["answer"], "wrong": a["wrong"], "met_before": met_b, "met_after": met_a,
                          "words_before": len(b["answer"].split()), "words_after": len(a["answer"].split())}
        model.add(a["model"])
        print(f"{'BROKE   ' if was and not now else 'fixed   ' if now and not was else 'same    '} {case['id']}  "
              f"{'right' if was else 'wrong'} before, {'right' if now else 'wrong'} after, {row['words'][0]} to {row['words'][1]} words"
              + (f"  {'; '.join(row['wrong'])}" if row["wrong"] else ""), flush=True)
        return row

    model = set()
    print(f"{len(cases)} questions, each with and without the change. Four at a time.", flush=True)
    pool = ThreadPoolExecutor(4)
    try:
        rows = list(pool.map(one, cases))
    except (RuntimeError, KeyboardInterrupt) as error:
        pool.shutdown(wait=False, cancel_futures=True)
        sys.exit(f"\nStopped, and nothing was saved. {error}\nIf a view or column is missing, load the shop again (python3 db/load.py) and run this again.")
    skipped = [c["id"] for c, r in zip(cases, rows) if r is None]
    rows = [r for r in rows if r]
    if not rows:
        sys.exit("This shop has nothing to try the change on.")
    aims = [r["aim"] for r in rows if "aim" in r]
    asked, rows = [r for r in rows if not r["scored"]], [r for r in rows if r["scored"]]
    slim = lambda r: {k: r[k] for k in ("id", "question", "before", "after", "wrong")}
    average = lambda i: round(sum(r["words"][i] for r in rows + asked) / len(rows + asked))
    result = {"id": name, "shop": shop, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "model": ", ".join(sorted(m for m in model if m)) or None,
              "print": stamp, "questions": len(rows), "before": sum(r["was"] for r in rows), "after": sum(r["now"] for r in rows),
              "broke": [slim(r) for r in rows + asked if r["was"] and not r["now"]], "fixed": [slim(r) for r in rows if r["now"] and not r["was"]],
              "words": {"before": average(0), "after": average(1)},
              "loose": {"before": sum(r["loose"][0] for r in rows + asked), "after": sum(r["loose"][1] for r in rows + asked)}, "aim": aims, "skipped": skipped}
    print()
    if rows:
        print(f"Test questions right before the change: {result['before']} of {len(rows)}. Right with it: {result['after']} of {len(rows)}.")
    print(f"Average answer: {result['words']['before']} words before, {result['words']['after']} with it.")
    print(f"Numbers to check by hand: {result['loose']['before']} before, {result['loose']['after']} with it.")
    for a in aims:
        print(f"What it is for, {a['id']}: {'met' if a['met_before'] else 'not met'} before ({a['words_before']} words), {'met' if a['met_after'] else 'not met'} with it ({a['words_after']} words).")
    if result["broke"]:
        print("Broken by the change: " + ", ".join(r["id"] for r in result["broke"]))
    if quick:
        print("This was a first look and is not saved. Run it without --quick for the test that counts.")
        return
    if result["before"] * 10 < len(rows) * 8:
        sys.exit("Fewer than 8 in 10 were right even without the change, so this test cannot tell. Nothing was saved. Run evals/run.py first and see what is wrong.")
    os.makedirs(os.path.join(HERE, "reports"), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print("Now open Accuracy in the web app to say yes or no.")


if __name__ == "__main__":
    main()
