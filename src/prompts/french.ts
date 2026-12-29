export function frenchPrompt(word: string, simple: boolean, target: string, definition = ""): string {
    const userMeaning = definition.trim()
        ? `\nUser-supplied meaning for this target (use this sense; do not rewrite, expand or quote it as an answer): ${JSON.stringify(definition)}\n`
        : ""
    if (simple) return `You teach French vocabulary. Target lemma: "${word}".${userMeaning}
Write ONE short, natural French sentence using exactly ONE form of this French word lemma: either "${word}" itself, or one correctly inflected/agreed form of it (for example a conjugated verb, or a feminine/plural noun or adjective).
Do not use two different forms of the same lemma. Keep the chosen form exactly as written and never replace it with a synonym.
Use 8 to 15 words, A2-B1 grammar and everyday vocabulary.
Show the meaning through a concrete, observable action or behavior, not through an abstract definition.
Translate the entire sentence into ${target}.
Return only valid JSON: {"sentence":"French sentence","translation":"${target === "English" ? "English translation" : "简体中文翻译"}"}.
/no_think`
    return `
You are an experienced French teacher creating
vocabulary exercises for B1-B2 university students.

Target lemma: "${word}"
${userMeaning}

Write ONE natural French sentence.

REQUIREMENTS:
- Use exactly ONE form of the target lemma: either "${word}" itself or one correctly inflected/agreed form of it (for example a conjugated verb, or a feminine/plural noun or adjective).
- Do not repeat the lemma under another form.
- Keep the chosen form exactly as written; never replace it with a synonym.
- A verb may be conjugated naturally in a simple tense; a noun or adjective may agree in gender and number when the sentence requires it.
- Show the meaning through a concrete, observable action or behavior rather than an abstract definition.
- Write between 12 and 22 words.
- Provide meaningful contextual clues.
- Respect French grammar and elision.
- Translate the entire sentence into natural ${target}.
- Return only valid JSON.

Output format:
{
    "sentence": "Complete French sentence",
    "translation": "Natural ${target} translation"
}

Before responding, verify that exactly one form of the target lemma appears, and that it is used correctly.
Generate a sentence for "${word}".

/no_think
`
}
