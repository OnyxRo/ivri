import unittest
from bg_control import fast


def row(role, name, value="", state="", off=False):
    return {"role": role, "name": name, "value": value, "state": state, "off": off, "el": None}


class Match(unittest.TestCase):
    rows = [row("Text", "Sign in"), row("Link", "Sign in with Google"), row("Button", "Sign in"),
            row("Link", "How to sign in"), row("Button", "Next", off=True), row("Button", "Next")]

    def test_exact_beats_partial_and_text_is_skipped(self):
        self.assertIs(fast.match(self.rows, "sign in"), self.rows[2])

    def test_role_and_nth(self):
        self.assertIs(fast.match(self.rows, "sign in", "hyperlink"), self.rows[1])
        self.assertIs(fast.match(self.rows, "sign in", "link", 1), self.rows[3])

    def test_visible_first(self):
        self.assertIs(fast.match(self.rows, "Next"), self.rows[5])

    def test_nothing(self):
        self.assertIsNone(fast.match(self.rows, "Log out"))


class Diff(unittest.TestCase):
    def test_counts_repeats_and_state(self):
        a = [row("Link", "Reply"), row("CheckBox", "Wrap", state="off")]
        b = [row("Link", "Reply"), row("Link", "Reply"), row("CheckBox", "Wrap", state="on")]
        added, gone = fast.diff(a, b)
        self.assertEqual([(r["name"], r["state"]) for r in added], [("Reply", ""), ("Wrap", "on")])
        self.assertEqual([r["state"] for r in gone], ["off"])


if __name__ == "__main__":
    unittest.main()
