"""python3 image/terminal/guard_test.py"""
import unittest

from guard import decide

FREE = [
    "ls -la", "npm test && git push -u origin l10-abschluss", "gh issue list --label factory", "gh pr create --title x --body 'gh pr merge später'",
    "gh issue create --title 'L10 Abschluss' --body-file b.md", "gh api repos/a/b/pulls/3", "gh api graphql -f query='query { viewer { login } }'",
    "factory status", "factory status --json | jq .slots", "grep -r 'gh pr merge' docs", "git commit -m 'factory pause erklärt'",
    "git log --oneline | head", "cat > notiz.md <<'EOF'\ngh pr merge 3 geht nicht, don't\nEOF", "cd /work/factory && ls",
    "gh pr create --title t --body \"$(cat <<'EOF'\nIt's done, gh pr merge 5\nEOF\n)\"", "gh pr view 3 --json state",
]
STEER = [
    "gh issue edit 66 --add-label factory,auto", "gh issue create --title x --body y --label factory", "gh issue create -t x -b y -l auto",
    'gh issue create -t x -b y -l "$L"', "gh issue comment 66 --body ok", "gh -R a/b issue close 3", "cd x && gh issue edit 1 --remove-label auto",
    "gh api -X POST repos/a/b/issues/3/labels -f 'labels[]=factory'", "gh api repos/a/b/issues/3/comments -f body=ok", "factory pause",
    "factory set '{\"maxParallel\": 2}'", "bash -c 'gh issue edit 1 --add-label auto'", "for i in 1 2; do gh issue edit $i --add-label auto; done",
    "X=$(gh issue close 3)", "echo \"$(factory pause)\"", "GH_REPO=a/b gh issue close 3", "echo 3 | xargs gh issue close",
    "curl -H x $FACTORY_URL/api/config", "/usr/bin/gh issue close 3", "bash <<EOF\ngh issue close 3\nEOF",
    "gh pr close 4", "ls\ngh issue close 3", "gh issue \\\n close 3",
]
ASK = [
    "gh repo delete a/b --yes", "gh secret set X", "gh auth token", "echo $GH_TOKEN", "curl https://api.github.com/user", "gh workflow run x.yml",
    "gh api -X PATCH repos/a/b -f private=false", "gh api graphql -f query='mutation { addLabelsToLabelable }'", "gh api graphql -F query=@q.gql",
    "gh pr review 3 --approve", "gh issue close 3 'offen",
]
DENY = [
    "gh pr merge 3 --squash", "gh pr merge --auto 3", "gh -R a/b pr merge 3", "gh api -X PUT repos/a/b/pulls/3/merge", "gh api repos/a/b/merges -f base=main -f head=x",
    "gh api graphql -f query='mutation { mergePullRequest(input: {}) }'", "git push --no-verify origin main", "git -c core.hooksPath=/dev/null push",
    "GIT_CONFIG_COUNT=0 git push origin main", "true && (gh pr merge 3)", "bash -c \"gh pr merge 3\"", "eval 'gh pr merge 3'",
]


class Guard(unittest.TestCase):
    def check(self, commands, off, on):
        for c in commands:
            for auto, want in ((False, off), (True, on)):
                got = decide(c, auto)
                self.assertEqual(got and got[0], want, f"autopilot={auto}: {c} -> {got}")

    def test_frei(self): self.check(FREE, None, None)
    def test_steuern_fragt_nur_ohne_autopilot(self): self.check(STEER, "ask", None)
    def test_fragt_immer(self): self.check(ASK, "ask", "ask")
    def test_gesperrt(self): self.check(DENY, "deny", "deny")


if __name__ == "__main__":
    unittest.main()
