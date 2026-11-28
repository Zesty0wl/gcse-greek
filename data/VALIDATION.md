# Vocabulary validation report

Source: `gcse_class_greek_dvl_rvl_v1.5.xlsx` — *Defined Vocabulary List: For Assessment between 2018 and 2027*.

409 entries: 63 adjective, 120 noun, 71 other, 21 preposition, 17 pronoun, 117 verb.

## Corrections applied to the source

| Row | Source | Corrected | Reason |
|---|---|---|---|
| 18 | ᾿Аθῆναι, ᾿Аθηνῶν, αἱ | Ἀθῆναι, Ἀθηνῶν, αἱ | encoding repair (lookalike/detached character) |
| 19 | ᾿Аθηναῖοι, ᾿Аθηναίων, οἱ | Ἀθηναῖοι, Ἀθηναίων, οἱ | encoding repair (lookalike/detached character) |
| 20 | ᾿Аθηναῖος, ᾿Аθηναῖα, ᾿Аθηναῖον | Ἀθηναῖος, Ἀθηναῖα, Ἀθηναῖον | encoding repair (lookalike/detached character) |
| 47 | ἄρχή, ἀρχῆς, ἡ | ἀρχή, ἀρχῆς, ἡ | ἄρχή had two accents and a wrong one on alpha; noun is ἀρχή |
| 55 | αὐτος, αὐτή, αὐτό | αὐτός, αὐτή, αὐτό | αὐτος was missing its accent |
| 98 | δι᾿ ὀλίγου | δι’ ὀλίγου | encoding repair (lookalike/detached character) |
| 113 | ἐγώ ἐμοῦ | ἐγώ, ἐμοῦ | punctuation tidy-up |
| 118 | εἰδώς, εἰδυῖα, εἰδός, (cf. οἶδα) | εἰδώς, εἰδυῖα, εἰδός (cf. οἶδα) | punctuation tidy-up |
| 133 | ῾Ελλάς, ῾Ελλάδος, ἡ | Ἑλλάς, Ἑλλάδος, ἡ | encoding repair (lookalike/detached character) |
| 134 | ῞Ελλην, ῞Ελληνος, ὁ | Ἕλλην, Ἕλληνος, ὁ | encoding repair (lookalike/detached character) |
| 144 | ἔπί + acc | ἐπί + acc | ἔπί had two accents; preposition is ἐπί |
| 152 | ἐσπέρα, ἑσπέρας, ἡ | ἑσπέρα, ἑσπέρας, ἡ | nominative had smooth breathing; ἑσπέρα takes rough (as the genitive shows) |
| 161 | ἔφη (cf. φήμι) | ἔφη (cf. φημί) | φήμι had the accent on the wrong syllable; verb is φημί |
| 271 | οἷος τ᾿ εἰμί | οἷος τ’ εἰμί | encoding repair (lookalike/detached character) |
| 367 | τίμη, τιμῆς, ἡ | τιμή, τιμῆς, ἡ | τίμη had the accent on the wrong syllable; noun is τιμή |

## Checks run on every Greek word

- Unicode NFC; no combining marks left over, so each letter is one precomposed character.
- No Cyrillic/Latin lookalike letters; breathings attached to their capitals.
- Exactly one accent per word (except proclitics/enclitics).
- Breathing present on initial vowels/rho and nowhere else.
- Accent position and type against the rules of recessive/persistent accent.
- Every form looked up on Wiktionary (lemma pages and their inflection tables); unmatched forms reviewed by hand (`scripts/verify_wiktionary.py`).

## Rule exceptions accepted

- καίπερ: enclitic -περ compound keeps the acute
- μήτε: enclitic -τε compound keeps the acute
- οὔτε: enclitic -τε compound keeps the acute
- ὥστε: enclitic -τε compound keeps the acute
- ἥδε: enclitic -δε compound keeps the acute
- πόλεως: Attic genitive in -εως keeps the antepenult acute
- μοι: enclitic pronoun
- ν: movable nu in ἔξεστι(ν)
- ς: optional sigma in οὕτω(ς)
