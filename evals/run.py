"""Ask Plumb every question in questions.yaml and score the answers against SQL.

    python3 evals/run.py <shop name>                  run every question
    python3 evals/run.py <shop name> --only data-date run one
    python3 evals/run.py <shop name> --dry            show the questions and correct answers, ask nothing

Each question goes through the real command line (assistant/src/ask.ts), so this tests the whole
path: prompt, tools, role check, database. A report is written to evals/reports/, which git ignores
because a real shop's report holds real item names.

Needs psql, pyyaml, Node, and DATABASE_URL, READER_DATABASE_URL and ANTHROPIC_API_KEY in .env.local.
"""
import datetime as dt, os, re, subprocess, sys, time
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "db"))
from load import from_env_file

MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December"]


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


def holds(answer, value):
    """Is this value in the answer? A number must stand alone, so 12 is not found inside 120."""
    value = plain(str(value)).strip()
    if re.fullmatch(r"\d+", value):
        return re.search(rf"(?<![\d.,]){value}(?![\d]|[.,]\d)", answer) is not None
    return value in answer


def date_forms(iso):
    d = dt.date.fromisoformat(iso)
    month = MONTHS[d.month - 1]
    return [iso, f"{d.day} {month} {d.year}", f"{d.day} {month[:3]} {d.year}", f"{month} {d.day}, {d.year}",
            f"{month[:3]} {d.day}, {d.year}", f"{d.day:02d}/{d.month:02d}/{d.year}", f"{d.day} {month}", f"{d.day} {month[:3]}"]


def score(case, expected, answer, tool_lines):
    """Return a list of what went wrong. Empty means the answer passes."""
    wrong, text, check = [], plain(answer), case.get("check", "all")
    if check == "date":
        if not any(plain(f) in text for f in date_forms(expected[0])):
            wrong.append(f"date {expected[0]} not in the answer")
    elif check == "month":
        if MONTHS[int(expected[0]) - 1].lower() not in text:
            wrong.append(f"month {MONTHS[int(expected[0]) - 1]} not in the answer")
    elif check == "none":
        shown = [v for v in expected if holds(text, v)]
        if shown:
            wrong.append("showed what it must not: " + ", ".join(shown[:3]))
    else:
        missing = [v for v in expected if not holds(text, v)]
        if check == "any" and len(missing) == len(expected) or check == "all" and missing:
            wrong.append("missing from the answer: " + ", ".join(missing[:3]))
    for word in case.get("says", []):
        if word.lower() not in text:
            wrong.append(f'does not say "{word}"')
    if case.get("tool") and not any(f"[tool] {case['tool']} " in line for line in tool_lines):
        wrong.append(f"did not call {case['tool']}")
    if case.get("refused") and not any("(refused or failed)" in line for line in tool_lines):
        wrong.append("the tool call was not refused")
    return wrong


def ask(shop, role, question):
    """One question through the real command line. Returns answer, tool lines, tokens in, tokens out, seconds."""
    started = time.time()
    done = subprocess.run(["npx", "tsx", "src/ask.ts", "--shop", shop, "--role", role, "--as", "eval", question],
                          cwd=os.path.join(REPO, "assistant"), text=True, capture_output=True)
    seconds = time.time() - started
    tool_lines = [line for line in done.stderr.split("\n") if "[tool]" in line]
    usage = re.search(r"\[usage\] (\d+) tokens in .*?(\d+) out", done.stderr)
    tokens = (int(usage.group(1)), int(usage.group(2))) if usage else (0, 0)
    answer = done.stdout.strip() or done.stderr.strip()
    return answer, tool_lines, tokens[0], tokens[1], seconds


def main():
    args = sys.argv[1:]
    if not args or args[0].startswith("--"):
        sys.exit(__doc__)
    shop, dry = args[0], "--dry" in args
    only = args[args.index("--only") + 1] if "--only" in args else None
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")
    with open(os.path.join(HERE, "questions.yaml"), encoding="utf-8") as f:
        cases = [c for c in yaml.safe_load(f) if only in (None, c["id"])]

    results, report = [], []
    for case in cases:
        item = None
        if case.get("item_sql"):
            found = query(url, shop, case["item_sql"])
            item = found[0] if found else None
        question = case["question"].replace("{item}", item or "")
        expected = query(url, shop, case["sql"], item) if item or not case.get("item_sql") else []
        check = case.get("check", "all")
        if not expected and check != "none":
            results.append((case["id"], "skipped", "this shop has nothing that fits the question", 0, 0, 0.0))
            print(f"skipped  {case['id']}: this shop has nothing that fits the question")
            continue
        if dry:
            print(f"{case['id']}\n  asks: {question}\n  {check}: {'; '.join(expected[:8])}{' ...' if len(expected) > 8 else ''}")
            continue
        answer, tool_lines, t_in, t_out, seconds = ask(shop, case.get("role", "owner"), question)
        wrong = score(case, expected, answer, tool_lines)
        results.append((case["id"], "failed" if wrong else "passed", "; ".join(wrong), t_in, t_out, seconds))
        print(f"{'FAILED ' if wrong else 'passed '}  {case['id']}  ({seconds:.0f}s){'  ' + '; '.join(wrong) if wrong else ''}")
        report += [f"## {case['id']}: {'failed' if wrong else 'passed'}", "", f"Question ({case.get('role', 'owner')}): {question}", "",
                   f"Correct answer from SQL ({check}): {'; '.join(expected)}", "", "Ask Plumb said:", "", answer, ""]
        if wrong:
            report += ["What went wrong: " + "; ".join(wrong), ""]
    if dry:
        return

    asked = [r for r in results if r[1] != "skipped"]
    passed = [r for r in asked if r[1] == "passed"]
    t_in, t_out, seconds = (sum(r[i] for r in asked) for i in (3, 4, 5))
    n = max(len(asked), 1)
    summary = [f"{len(passed)} of {len(asked)} passed ({100 * len(passed) // n}%). {len(results) - len(asked)} skipped.",
               f"Per question on average: {t_in // n} tokens in, {t_out // n} tokens out, {seconds / n:.0f} seconds."]
    failures = [f"- {r[0]}: {r[2]}" for r in asked if r[1] == "failed"]
    print("\n" + "\n".join(summary + (["Failures:"] + failures if failures else [])))

    os.makedirs(os.path.join(HERE, "reports"), exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y-%m-%d-%H%M")
    path = os.path.join(HERE, "reports", f"{shop.replace(' ', '-')}-{stamp}.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join([f"# Ask Plumb eval, {shop}, {stamp}", ""] + summary + [""] +
                          (["Failures:", ""] + failures + [""] if failures else []) + report))
    print(f"Full report: {path}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
