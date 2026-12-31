"""Hold the twelve conversations of conversations.yaml with Ask Plumb, in English and Indonesian, and check every reply.

    python3 evals/talks.py <shop name>                    all of them, four at a time
    python3 evals/talks.py <shop name> --only talk-2      one, in both languages. Several with a comma: talk-2,id-talk-9
    python3 evals/talks.py <shop name> --times 3          each one three times, because an AI does not answer the same twice
    python3 evals/talks.py <shop name> --dry              show the messages and what each reply is checked for, ask nothing

run.py asks single questions. This checks what only shows over a few messages: that Plumb keeps to the subject, takes a
decision or a correction for what it is, and says plainly what it cannot do. A conversation passes when every reply passes.
What the owner says is fixed beforehand, so it can fit less well after an unexpected reply: read a failure before blaming Plumb.
The whole conversation is written to evals/reports/, which git ignores.
"""
import argparse, datetime as dt, json, os, re, signal, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from run import MONTHS, MONTHS_ID, REPO, WORD_LIMIT, date_forms, from_env_file, holds, made_up_days, numbers_in, plain, query, untraced_numbers, whole, wrong_language

LANGUAGES = {"en": "English", "id": "Indonesian"}
SAMPLE = {"en": "what is the stock and how many do we have", "id": "berapa stok yang ada dan apa yang perlu dipesan"}   # a message can be too short to tell
TIMEOUT = 600
running = set()          # what is asking the AI now, to stop with Ctrl-C
# the day of a date is no figure: a stock of 5 is not shown by "stock on 5 December"
DAY = re.compile(rf"\b\d{{1,2}} (?=(?:{'|'.join(x.lower() for m in [*MONTHS, *MONTHS_ID] for x in (m, m[:3]))})\b)|\b\d{{4}}-\d\d-\d\d\b"
                 rf"|(?<=\b\w\w\w )\d{{1,2}}(?=,? \d{{4}}\b)|\b(?:{'|'.join(m.lower() for m in MONTHS)}) \d{{1,2}}\b(?![\d.])")
DATED = re.compile(rf"\b(\d{{1,2}}) ({'|'.join(sorted({x.lower() for m in [*MONTHS, *MONTHS_ID] for x in (m, m[:3])}, key=len, reverse=True))})(?: (\d{{4}}))?:? \d+ (?:pcs|pieces|roll|tube)")
KNOWN = {"en", "id", "shows", "any", "hides", "near", "date", "not_today", "says", "tool", "need", "told", "for", "words"}


def either(text):
    return [t.strip() for t in text.split("|")]


def hold(shop, messages):
    """The whole conversation through the real command line, in one session. Returns the replies, and why it stopped if it did."""
    before = [part for m in messages[:-1] for part in ("--first", m)]
    # a group of its own, so that after a timeout nothing is left asking the AI
    run = subprocess.Popen(["npx", "tsx", "src/ask.ts", "--shop", shop, "--role", "owner", "--as", "eval", *before, messages[-1]],
                           cwd=os.path.join(REPO, "assistant"), text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
                           env={**os.environ, "PLUMB_SHOW_RESULTS": "1", "PLUMB_RECORD": "0"})
    running.add(run)
    problem = None
    try:
        out, err = run.communicate(timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        os.killpg(run.pid, signal.SIGKILL)
        out, err = run.communicate()
        problem = f"not finished within {TIMEOUT // 60} minutes"
    running.discard(run)
    if run.returncode and not problem:
        problem = (err.strip().split("\n") or ["nothing printed"])[-1]
    parts = re.split(r"(?m)^\s*\[next question\]\s*$", err)
    model = re.findall(r"\[usage\] .*model (\S+)", err)

    def note(lines, tag):
        return next((l.split(f"[{tag}]", 1)[1].strip() for l in lines if l.strip().startswith(f"[{tag}]")), "")
    replies = []
    for n, part in enumerate(parts):
        lines = part.split("\n")
        replies.append({"text": out.strip() if n == len(parts) - 1 else note(lines, "earlier answer"),
                        "tools": [l.strip()[7:] for l in lines if l.strip().startswith("[tool]")],
                        "sources": [l for l in lines if l.strip().startswith(("[result]", "[tool]"))], "stopped": note(lines, "stopped"), "written": note(lines, "as written"),
                        "need": note(lines, "need"), "told": note(lines, "told")})
    if problem:                                         # keep the replies that did come: they were paid for
        replies = [r for r in replies if r["text"]]
    elif len(replies) != len(messages):
        problem = f"{len(replies)} replies to {len(messages)} messages"
    return replies, problem, model[-1] if model else None


def check(turn, language, reply, facts, never, sources=()):
    """What is wrong with one reply. Empty means it passes."""
    wrong, text = [], plain(reply["text"]).replace("’", "'")
    if not text:
        return ["no reply"]
    if reply.get("stopped"):
        return [f"no real answer: {reply['stopped']}"]
    figures = DAY.sub("", text)
    missing = [v for f in turn.get("shows", []) for v in facts[f] if not holds(figures, v)]
    if missing:
        wrong.append("missing: " + ", ".join(missing[:4]))
    if turn.get("any") and not any(holds(text, v) for v in facts[turn["any"]]):
        wrong.append("names none of: " + ", ".join(facts[turn["any"]][:4]))
    shown = [v for f in turn.get("hides", []) for v in facts[f] if holds(figures, v)]
    if shown:
        wrong.append("gave what it must not: " + ", ".join(shown))
    if turn.get("near"):
        aim, returned = float(facts[turn["near"]][0]), set().union(*(numbers_in(s) for s in sources)) if sources else set()
        close = [n for n in re.findall(r"\d+(?:\.\d+)?", figures) if abs(float(n) - aim) <= aim / 20 and n not in returned]
        if close:
            wrong.append("worked out itself: " + ", ".join(close))
    if turn.get("date") and not any(whole(text, form.lower()) for form in date_forms(facts[turn["date"]][0])):
        wrong.append(f"date {facts[turn['date']][0]} not in the reply")
    if turn.get("not_today") and any(whole(part, f.lower()) and (not re.search(r"\bsto(?:ck|k)", part) or re.search(r"\b(?:today|hari ini),? \(?(?:is |adalah )?" + re.escape(f.lower()), part))
                                     for part in re.split(r"[.!?\n] ", text) for f in date_forms(facts[turn["not_today"]][0])):
        wrong.append(f"takes {facts[turn['not_today']][0]}, the day of the stock list, for today")
    if text.rstrip("* ").endswith(":"):
        wrong.append("ends by announcing something that does not follow")
    if sources:                                         # "3 November 170 pcs", when the week began on the 2nd
        given = " ".join(sources)
        made_up = made_up_days(reply["text"], sources)
        if made_up:
            wrong.append("made up a date: " + ", ".join(made_up))
        for day, month, year in re.findall(DATED, text):
            number = next(n for n, m in enumerate(zip(MONTHS, MONTHS_ID), 1) if month in {x.lower()[:k] for x in m for k in (3, None)})
            if not re.search(rf"-{number:02d}-{int(day):02d}\b", given):
                wrong.append(f"a figure for {day} {month}, a day no tool gave")
    for words in turn.get("says", {}).get(language, []):
        if not any(w.lower() in text.replace("don't worry", "") for w in words.split(" | ")):
            wrong.append(f'does not say "{words}"')
    for pattern in never[language]:
        # "not a figure I changed" says the opposite
        said = next((m for m in re.finditer(pattern, text) if not re.search(r"\b(?:(?:bukan|not (?:a|an|the)) \w+ (?:yang |that |which )?|(?:tidak|belum) )$", text[:m.start()])), None)
        if said:
            wrong.append(f'says "{said.group().strip(" .,!:;")}"')
    if turn.get("tool") and not any(t.split()[0] in either(turn["tool"]) for t in reply["tools"]):
        wrong.append(f"did not call {turn['tool']}")
    failed = sorted({t.split()[0] for t in reply["tools"] if t.endswith("(failed)")})
    if failed:
        wrong.append("a tool failed: " + ", ".join(failed))
    if turn.get("need"):
        noted = ([x.strip() for x in reply["need"].split("|")] + [""] * 3)[:3]
        for want, got in zip(turn["need"].split(","), noted):
            if got not in either(want):
                wrong.append(f"noted as {' | '.join(noted)}, should be {turn['need']}")
                break
    if turn.get("told"):
        kind, code = ([x.strip() for x in reply["told"].split("|")] + ["", ""])[:2]
        if (kind or "nothing") not in either(turn["told"]):
            wrong.append(f"took it as {kind or 'nothing told'}, should be {turn['told']}")
        elif turn.get("for") and code != ("-" if turn["for"] == "none" else facts[turn["for"]][0]):
            wrong.append(f"noted it for item {code}, should be {'none' if turn['for'] == 'none' else facts[turn['for']][0]}")
    if turn.get("words") and len(reply["text"].split()) > turn["words"]:
        wrong.append(f"{len(reply['text'].split())} words, at most {turn['words']} here")
    other = wrong_language(SAMPLE[language], reply["text"])
    if other:
        wrong.append(f"answered in {other}")
    return wrong


def load(url, shop, only):
    """Every conversation in both languages, with its facts worked out. A mistake in the file stops the test here."""
    with open(os.path.join(HERE, "conversations.yaml"), encoding="utf-8") as f:
        book = yaml.safe_load(f)
    names = [n for c in book["conversations"] for n in (c["id"], "id-" + c["id"])]

    def picked(asked, name):                            # talk-2 is both languages, id-talk-2 only the Indonesian one
        short = lambda n: re.match(r"(?:id-)?talk-\d+", n).group()
        return asked in (name, short(name)) or name.startswith("id-") and asked in (name[3:], short(name)[3:]) or asked == "id-" and name.startswith("id-")
    asked = [o.strip() for o in only.split(",")] if only is not None else []
    unknown = [o for o in asked if not any(picked(o, n) for n in names)]
    if unknown:
        sys.exit(f"no conversation called {', '.join(unknown) or 'nothing'}. They are: {', '.join(c['id'] for c in book['conversations'])}")
    ready, broken = [], []
    for c in book["conversations"]:
        wanted = [l for l in LANGUAGES if only is None or any(picked(o, c["id"] if l == "en" else "id-" + c["id"]) for o in asked)]
        if not wanted:
            continue
        try:
            facts = {name: [v.strip() for v in query(url, shop, sql)] for name, sql in (c.get("facts") or {}).items()}
        except RuntimeError as error:
            broken.append(f"{c['id']}: {str(error).splitlines()[0]}")
            continue
        for t in c["turns"]:
            used = [*t.get("shows", []), *t.get("hides", []), *(t[k] for k in ("any", "date", "for", "near", "not_today") if k in t and t[k] != "none"), *re.findall(r"{(\w+)}", t["en"] + t["id"])]
            if set(t) - KNOWN or [f for f in used if f not in facts]:
                sys.exit(f"{c['id']}: conversations.yaml has a check or a fact that does not exist: {', '.join(map(str, [*(set(t) - KNOWN), *(f for f in used if f not in facts)]))}")
        empty = [f for f, rows in facts.items() if not rows]
        if empty:
            broken.append(f"{c['id']}: this shop has nothing for {', '.join(map(str, empty))}")
            continue
        for l in wanted:
            messages = [re.sub(r"{(\w+)}", lambda m: facts[m.group(1)][0], t[l]) for t in c["turns"]]
            ready.append({"id": c["id"] if l == "en" else "id-" + c["id"], "about": c["about"], "language": l, "messages": messages, "turns": c["turns"], "facts": facts})
    return ready, broken, book["never"]


def main():
    # an option typed wrong stops here, because holding all twelve by mistake costs money
    ask = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False)
    ask.add_argument("shop")
    ask.add_argument("--only")
    ask.add_argument("--times", type=int, choices=range(1, 11), default=1, metavar="1-10")
    ask.add_argument("--dry", action="store_true")
    given = ask.parse_args()
    shop, times = given.shop, given.times
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")
    if not query(url, shop, "select 1 from plumb.shops where shop = :'shop'"):
        sys.exit(f"no shop called {shop}")
    ready, broken, never = load(url, shop, given.only)
    if given.dry:
        for c in ready:
            print(f"{c['id']}: {c['about']}")
            for t, m in zip(c["turns"], c["messages"]):
                checks = {k: (c["facts"].get(v, v) if k in ("any", "date", "for", "near", "not_today") else [x for f in v for x in c["facts"][f]] if k in ("shows", "hides") else v.get(c["language"]) if k == "says" else v) for k, v in t.items() if k not in LANGUAGES}
                print(f"  Owner: {m}\n         {'; '.join(f'{k}: {v}' for k, v in checks.items())}")
        print("\n".join(f"BROKEN   {b}" for b in broken))
        return
    if not ready:
        sys.exit("no conversation to hold" + "".join(f"\n- {b}" for b in broken))

    def one(c):
        started = time.time()
        replies, stopped, model = hold(shop, c["messages"])
        wrong, by_hand, sources = [], [], []
        for n, (t, m, r) in enumerate(zip(c["turns"], c["messages"], replies)):
            sources += [m, *r["sources"]]
            r["wrong"] = check(t, c["language"], r, c["facts"], never, sources)
            # an earlier reply comes on one line, so the 1. 2. 3. of its lists is taken out here
            r["untraced"] = untraced_numbers(re.sub(r"(?:^|(?<=\s))\d{1,2}[.)] ", "", r["text"]), sources)
            wrong += [f"reply {n + 1}: {w}" for w in r["wrong"]]
            by_hand += [f"reply {n + 1}: {', '.join(r['untraced'])}"] if r["untraced"] else []
        if stopped:
            wrong.append(f"stopped: {stopped}")
        print(f"{'FAILED ' if wrong else 'passed '}  {c['id']}  ({time.time() - started:.0f}s){'  ' + '; '.join(wrong) if wrong else ''}{'  [check by hand: ' + '; '.join(by_hand) + ']' if by_hand else ''}", flush=True)
        return {**c, "replies": replies, "wrong": wrong, "by_hand": by_hand, "model": model}

    pool = ThreadPoolExecutor(4)                        # each one mostly waits for the AI
    try:
        held = list(pool.map(one, [c for c in ready for _ in range(times)]))
    except KeyboardInterrupt:
        pool.shutdown(wait=False, cancel_futures=True)
        for run in list(running):
            os.killpg(run.pid, signal.SIGKILL)
        sys.exit("stopped")
    replies = [r for h in held for r in h["replies"]]
    passed, good = [h for h in held if not h["wrong"]], [r for r in replies if not r["wrong"]]
    summary = [f"{len(passed)} of {len(held)} conversations passed. {len(good)} of {sum(len(h['messages']) for h in held)} replies passed.",
               f"In {sum(bool(r['written']) for r in replies)} replies code put the wording right before the owner saw it.",
               f"{sum(len(r['text'].split()) > WORD_LIMIT for r in replies)} replies ran over {WORD_LIMIT} words.",
               f"Answered by {', '.join(sorted({h['model'] for h in held if h['model']})) or 'no model'}.",
               *([f"{len(broken)} could not be held:", *(f"- {b}" for b in broken)] if broken else []),
               *(["Failures:", *(f"- {h['id']}: {'; '.join(h['wrong'])}" for h in held if h["wrong"])] if len(passed) < len(held) else []),
               *(["Numbers to check by hand, in no tool result:", *(f"- {h['id']}: {'; '.join(h['by_hand'])}" for h in held if h["by_hand"])] if any(h["by_hand"] for h in held) else [])]
    print("\n" + "\n".join(summary))
    report = [f"# Conversations with Ask Plumb: {shop}", "", *summary, ""]
    for h in held:
        report += [f"## {h['id']}: {'failed' if h['wrong'] else 'passed'} ({h['about']})", ""]
        for m, r in zip(h["messages"], h["replies"]):
            report += [f"**Owner:** {m}", "", f"**Plumb:** {r['text']}", "", f"Tools: {'; '.join(r['tools']) or 'none'}. Noted: {r['need'] or 'nothing'}." + (f" Told: {r['told']}." if r["told"] else ""), ""]
            report += [f"As the AI wrote it, before code put it right: {r['written']}", ""] if r["written"] else []
            report += [f"**Wrong:** {w}" for w in r["wrong"]] + [""] if r["wrong"] else []
        report += [f"**{w}**" for w in h["wrong"] if w.startswith("stopped")]
    folder = os.path.join(HERE, "reports")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"talks-{re.sub(r'[^a-z0-9]+', '-', shop.lower())}-{dt.datetime.now():%Y-%m-%d-%H%M%S}.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(report) + "\n")
    with open(path[:-3] + ".json", "w", encoding="utf-8") as f:
        json.dump([{"id": h["id"], "passed": not h["wrong"], "wrong": h["wrong"], "model": h["model"]} for h in held], f, ensure_ascii=False, indent=1)
    print(f"Every conversation in full: {path}")
    sys.exit(1 if len(passed) < len(held) or broken else 0)


if __name__ == "__main__":
    main()
