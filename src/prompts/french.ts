export function frenchPrompt(word: string, simple: boolean, target: string): string {
    if (simple) return `You teach French vocabulary. Target word: "${word}".
Write ONE short, natural French sentence with "${word}" exactly once.
Keep "${word}" exactly as written. Never conjugate it or replace it with a synonym.
Use 8 to 15 words, A2-B1 grammar and everyday vocabulary.
Give a clear clue to the meaning through a concrete action or contrast.
For an infinitive, use "je vais", "nous devons" or "il faut" before "${word}".
Translate the entire sentence into ${target}.
The French sentence must contain the exact word "${word}".
Return only valid JSON: {"sentence":"French sentence","translation":"${target === "English" ? "English translation" : "简体中文翻译"}"}.
/no_think`
    return `
You are an experienced French teacher creating
vocabulary exercises for B1-B2 university students.

Target word: "${word}"

Write ONE natural French sentence.

STRICT REQUIREMENTS:
- The sentence MUST contain "${word}" exactly once.
- Preserve the EXACT spelling of the target word.
- NEVER conjugate the target verb.
- NEVER change gender or number of the target word.
- If the target is an infinitive, keep it infinitive.
- Use grammatical structures that allow infinitives,
  such as "pour", "il faut", "devoir", "pouvoir",
  "vouloir", or "afin de".

Example for "réussir":

WRONG:
"Il a réussi son examen."

CORRECT:
"Pour réussir son examen, il doit réviser
régulièrement et faire beaucoup d'exercices."

Additional requirements:
- Write between 12 and 22 words.
- Provide meaningful contextual clues.
- Avoid vague or generic sentences.
- Respect French grammar and elision.
- Translate the entire sentence into natural ${target}.
- Return only valid JSON.

Output format:
{
    "sentence": "Complete French sentence",
    "translation": "Natural ${target} translation"
}

Before responding, verify that "${word}"
appears exactly once without modification.

Generate a sentence for "${word}".

/no_think
`
}
