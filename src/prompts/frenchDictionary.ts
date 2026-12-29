import type { FrenchDictionaryEntry, FrenchDictionaryResult } from "../dictionary"
import { otherTargetWords } from "../sentenceCheck.ts"
import { avoidWordsInstruction, concreteBehaviorInstructions } from "./testPrompts.ts"

/** More hints distract small models; the stored data keeps up to six expressions. */
export const FRENCH_PROMPT_EXPRESSION_LIMIT = 3

export interface FrenchDictionaryPrompt {
    /** Complete prompt text, in French, ready to send to the model. */
    text: string
    /** The category/meaning selected for this prompt (first dictionary entry). */
    category: string
    /** Optional source expressions shown to the model. Empty when the entry has none. */
    expressions: string[]
    /** Complete short gloss shown to the model, when present. */
    gloss: string | undefined
}

export interface FrenchDictionaryPromptOptions {
    /** Other target words of the same exercise group; they must not occur in the generated sentence. */
    avoidWords?: readonly string[]
}

function countTargetOccurrences(sentence: string, target: string): number {
    // Apostrophe glyphs are typography, not a different spelling. Compare with
    // folded apostrophes while keeping the original source text in the prompt.
    const foldedSentence = sentence.normalize("NFC").replace(/[’‘‛ʼ′]/gu, "'")
    const foldedTarget = target.normalize("NFC").replace(/[’‘‛ʼ′]/gu, "'")
    const escaped = foldedTarget.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const pattern = new RegExp(`(?<![\\p{L}\\p{M}])${escaped}(?![\\p{L}\\p{M}])`, "giu")
    return foldedSentence.match(pattern)?.length ?? 0
}

/** Human-readable French category used in the prompt. */
export function frenchDictionaryCategory(entry: FrenchDictionaryEntry): string {
    if (entry.pos === "nom" && entry.gender) {
        return `${entry.pos} ${entry.gender}`
    }
    if (entry.pos === "verbe" && entry.verb) {
        const usage: string[] = []
        if (entry.verb.transitive) usage.push("transitif")
        if (entry.verb.intransitive) usage.push("intransitif")
        if (entry.verb.pronominal) usage.push("pronominal")
        if (usage.length) return `${entry.pos} ${usage.join(" et ")}`
    }
    return entry.pos
}

/**
 * Build a French generation prompt grounded in source dictionary facts.
 *
 * The first entry in the shard is used deliberately: Wiktionary page order is
 * stable, and all facts (category, gloss, expressions) then describe the same
 * lexical entry. We do not merge expressions from one homograph into another.
 * Expressions are auxiliary suggestions, never a condition for acceptance:
 * the model may ignore them or conjugate another verb inside them normally.
 * Returns null when the dictionary has no usable entry, so callers can fall
 * back to the ordinary prompt.
 */
export function buildFrenchDictionaryPrompt(
    word: string,
    result: FrenchDictionaryResult | null | undefined,
    options: FrenchDictionaryPromptOptions = {},
): FrenchDictionaryPrompt | null {
    const target = word.normalize("NFC").trim()
    const entry = result?.entries[0]
    if (!target || !entry || !entry.pos.trim()) return null

    const category = frenchDictionaryCategory(entry)
    // The extractor only publishes derived expressions for nouns: Wiktionary
    // does not POS-tag derived terms, so phrases under a verb/adjective may use
    // the token in another category (for example a nominal infinitive). Keep
    // the builder conservative even if a shard was edited by hand.
    const expressions = (entry.pos === "nom" ? entry.expressions ?? [] : [])
        .filter(expression => typeof expression === "string" && expression.trim().length > 0)
        // An expression with two occurrences would make the exact-once rule
        // impossible to satisfy. The extractor already enforces this; keep the
        // builder defensive for hand-edited shards.
        .filter(expression => countTargetOccurrences(expression, target) === 1)
        .slice(0, FRENCH_PROMPT_EXPRESSION_LIMIT)
        .map(expression => expression.trim())
    const gloss = entry.gloss?.trim()
    const otherTargets = otherTargetWords(target, options.avoidWords ?? [])
    const avoidLine = avoidWordsInstruction('fr', otherTargets)

    const lines = [
        `Mot : ${target}`,
        `Catégorie : ${category}`,
        ...(gloss ? [`Sens : ${gloss}`] : []),
        ...(expressions.length ? [`Expressions utiles (facultatif) : ${expressions.join(" ; ")}`] : []),
        ...(avoidLine ? [avoidLine] : []),
        "",
        "Écris une seule phrase naturelle en français de 8 à 15 mots.",
        `Utilise exactement une fois le mot cible « ${target} » : sa forme de base ou une seule forme conjuguée/accordée reconnue. N’emploie pas deux formes différentes de ce mot.`,
    ]

    if (entry.pos === "nom") {
        lines.push("Emploie le mot cible comme un nom ; ne l’utilise jamais comme un adverbe. Ajoute devant lui un déterminant ou une préposition appropriés (« le », « la », « du », « de la », « avec »). Tu peux l’accorder en genre et en nombre, mais n’utilise qu’une seule forme de ce nom.")
    } else if (entry.pos === "adjectif") {
        lines.push("Emploie le mot cible comme un adjectif se rapportant clairement à un nom. Tu peux l’accorder en genre et en nombre, mais n’utilise qu’une seule forme de cet adjectif.")
    } else if (entry.pos === "verbe") {
        lines.push("Tu peux conjuguer le verbe cible à un temps simple (ou employer l’infinitif), avec un sujet clair ; n’utilise qu’une seule forme de ce verbe et ne le répète pas.")
    } else {
        lines.push("Emploie le mot dans la catégorie indiquée.")
    }
    if (expressions.length) {
        lines.push("Les expressions ci-dessus sont des suggestions facultatives, pas une obligation.")
        lines.push("Tu peux en utiliser une, t’en inspirer, ou écrire une autre phrase naturelle sans les employer.")
        lines.push("Si tu utilises une expression, tu peux conjuguer ou accorder normalement les autres verbes et mots ; n’utilise qu’une seule forme du mot cible et jamais un synonyme à sa place.")
    }
    lines.push(
        ...concreteBehaviorInstructions("fr"),
        "Respecte la grammaire française.",
        "Réponds uniquement par la phrase complète.",
    )

    return {
        text: lines.join("\n"),
        category,
        expressions,
        gloss,
    }
}

/** Keep the word bank out of the prompt. The validator still checks every peer word. */
export function compactFrenchPrompt(word: string, hint: FrenchDictionaryPrompt, attempt: number): string {
    if (hint.category.startsWith("adjectif")) {
        const subject = ["Il", "Paul", "Mon frère"][attempt % 3]
        return "Écris une phrase de 5 à 18 mots commençant exactement par « " + subject + " est " + word + " quand ». Décris une action qui illustre cet adjectif. Réponds uniquement par la phrase complète."
    }
    const form = hint.category.startsWith("verbe") ? "Tu peux conjuguer ce verbe à un temps simple (ou employer l’infinitif), mais n’utilise qu’une seule forme de ce verbe."
        : hint.category.startsWith("nom") ? "Utilise ce nom comme un nom avec un déterminant ; tu peux l’accorder en genre et en nombre, mais n’utilise qu’une seule forme de ce nom."
        : "Accorde cet adjectif avec le nom qu’il qualifie, mais n’utilise qu’une seule forme de cet adjectif."
    const clue = attempt % 3 === 1 && hint.expressions.length
        ? "Suggestion facultative : " + hint.expressions[Math.floor(attempt / 3) % hint.expressions.length]
        : attempt % 3 === 2 && hint.gloss ? "Sens : " + hint.gloss : ""
    return [
        `Mot : ${word} (${hint.category}). Écris une phrase simple de 5 à 18 mots avec une seule forme de « ${word} » (pas deux formes différentes).`,
        form, "Montre une action concrète et observable, pas une définition abstraite.", clue,
        "Commence par « Elle » ou « Il ». Raconte ce qui se passe quand cette personne agit. Réponds uniquement par la phrase."
    ].filter(Boolean).join("\n")
}
