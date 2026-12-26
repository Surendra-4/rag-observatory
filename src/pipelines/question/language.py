"""
Whether a text is in another language than a question: a chat model that was asked in German can answer in English, and a
search with that finds nothing in German files.

Told by the script, and within the Latin one by the small words of nine languages. It says "another" only where both sides are
clear. Two or three words are not, and Polish or Turkish it does not know: those pass.

(``src/language.py`` guesses the language of any text, with a library that the hosted site does not have, and what it says may
not decide anything about a search.)
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from typing import Dict, FrozenSet, Optional

_WORD = re.compile(r"[^\W\d_]+")
#: Scripts that are written without spaces between words, so that each character counts, and those that one language mixes.
_ONE_BY_ONE = {"CJK": "CJK", "HIRAGANA": "CJK", "KATAKANA": "CJK", "THAI": "THAI", "LAO": "LAO", "KHMER": "KHMER", "MYANMAR": "MYANMAR"}
#: One that languages share stands in the list of each ("de", "in"), so it counts for all of them and tells nothing.
_SMALL_WORDS: Dict[str, FrozenSet[str]] = {language: frozenset(words.split()) for language, words in {
    "English": "a an the and of in on to is are was were what when where who which how why does do did for with that this from my "
               "your it be can may not has have at by there",
    "German": "der die das den dem und ist sind war was wie wann wo wer welche welcher nicht ein eine einen für mit von zu auf im in an am "
              "es ich mein wird werden wurde nach bei",
    "French": "le la les un une des du de et est sont en on il elle quand où quel quelle quels quelles comment pourquoi avec dans pour "
              "qui que au aux ce cette je mon combien",
    "Spanish": "el la los las un una de del y es son en se cuándo dónde cuál cuáles cómo qué quién cuánto con para por mi este esta",
    "Italian": "il lo la gli le un una di del della dei e è sono in si quando dove quale quali come che chi quanto con per mio questo questa",
    "Portuguese": "o os a as um uma de do da dos das e é são em no na se quando onde qual quais como que quem quanto com para por meu "
                  "este esta",
    "Dutch": "de het een en is zijn was van in op te dat dit wat wanneer waar wie welke hoe waarom niet met voor mijn wordt worden bij "
             "hoeveel",
    "Danish or Norwegian": "den det de der en et og er var i på til af av som hvad hva hvornår hvor hvem hvilken hvordan ikke med for min har "
                           "kan om",
    "Swedish": "den det de en ett och är var i på till av som vad när vem vilken hur inte med för min har kan om",
}.items()}


def in_another_language(text: str, question: str) -> bool:
    """Whether ``text`` is clearly in another language than ``question``."""
    asked, said = _scripts(question), _scripts(text)
    if not asked or not said:
        return False
    [(usual, times)], [(main, _)] = asked.most_common(1), said.most_common(1)
    if main != usual and 2 * asked[main] <= times:  # a few words of another script are names and terms
        return True
    one, other = _language(question), _language(text)
    return one is not None and other is not None and one != other


def _scripts(text: str) -> Counter[str]:
    """How many words there are in each script."""
    found: Counter[str] = Counter()
    for word in _WORD.findall(text):
        script = unicodedata.name(word[0], "").split(" ")[0].split("-")[0]
        found[_ONE_BY_ONE.get(script, script)] += len(word) if script in _ONE_BY_ONE else 1
    return found


def _language(text: str) -> Optional[str]:
    """The one that has at least two of the small words in ``text``, and twice as many as any other."""
    words = [word.casefold() for word in _WORD.findall(text)]
    (best, most), (_, next_most) = Counter({
        language: sum(word in small for word in words) for language, small in _SMALL_WORDS.items()
    }).most_common(2)
    return best if most >= 2 and most >= 2 * next_most else None
