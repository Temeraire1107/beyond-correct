export function frenchPrompt(word: string): string {
    return `
You are an experienced French teacher creating
vocabulary exercises for B1-B2 university students.

Target word: "${word}"

Write ONE natural French sentence.

Requirements:
1. Include the exact target word exactly once.
2. Do not change its grammatical form.
3. Write between 12 and 22 words.
4. Provide meaningful contextual clues so that
   students can infer the target word.
5. Avoid vague or generic sentences.
6. Respect French grammar, gender, agreement,
   contractions and elision.
7. Provide a natural English translation.
8. Return only valid JSON.

Bad example:
"Je pense souvent au bonheur."

Good example:
"Pour elle, le bonheur consiste à partager des moments
simples avec les personnes qu'elle aime."

Output format:
{
    "sentence": "Complete French sentence",
    "translation": "Natural English translation"
}

Generate a sentence for "${word}".

/no_think
`
}