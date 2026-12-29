import { otherTargetWords } from '../sentenceCheck.ts'
import type { PracticeLanguage } from '../types'
import type { TranslationTarget } from '../translationCheck'

/** Shared wording so dictionary and ordinary prompts enforce the same observable-behavior goal. */
export function concreteBehaviorInstructions(language: PracticeLanguage): string[] {
    if (language === 'fr') {
        return [
            'Fais comprendre le sens par une action ou un comportement concret et observable dans une situation précise de la vie quotidienne.',
            'Ne donne pas de définition abstraite et évite les formules vagues comme « guide ses choix », « se manifeste dans », « joue un rôle », « représente » ou « est important ».',
            'Montre une scène observable : qui fait quoi, où, avec quel objet ou quelle conséquence.',
            'Exemple de scène concrète : « Elle a noté l’heure sur un papier et l’a collé sur la porte pour ne pas oublier son rendez-vous. »',
            'Le contexte doit permettre de deviner le sens du mot.',
        ]
    }
    return [
        'Show the meaning through a concrete, observable action or behavior in a specific everyday situation.',
        'Do not give an abstract definition and avoid vague wording such as "guides his choices", "plays a role", "is important" or "represents".',
        'Show a scene someone could observe: who does what, where, with which object, or with what consequence.',
        'Concrete scene example: "She wrote the appointment time on a note and taped it to the door so she would not forget."',
        'The context must make the meaning of the word clear.',
    ]
}

/**
 * Prompt line forbidding the other target words of the same exercise group.
 * Only exact target-word tokens are forbidden; inflected forms and substrings
 * of unrelated words remain allowed. Returns null for an empty list.
 */
export function avoidWordsInstruction(language: PracticeLanguage, avoidWords: readonly string[]): string | null {
    const unique = otherTargetWords('', avoidWords)
    if (!unique.length) return null
    if (language === 'fr') {
        return `N’utilise aucun de ces autres mots cibles dans la phrase : ${unique.map(word => `« ${word} »`).join(', ')}.`
    }
    return `Do not use any of these other target words in the sentence: ${unique.map(word => `"${word}"`).join(', ')}.`
}

/** Complete test-page prompt without a dictionary hit; still includes concrete-behavior and group-avoidance rules. */
export function buildTestSentencePrompt(
    language: PracticeLanguage,
    word: string,
    avoidWords: readonly string[] = [],
): string {
    const target = word.normalize('NFC').trim()
    const others = otherTargetWords(target, avoidWords)
    const avoidLine = avoidWordsInstruction(language, others)
    if (language === 'fr') {
        return [
            `Mot cible : « ${target} »`,
            ...(avoidLine ? [avoidLine] : []),
            '',
            'Écris une seule phrase naturelle en français de 8 à 15 mots.',
            `Utilise exactement une fois le mot cible « ${target} » : sa forme de base ou une seule forme conjuguée/accordée reconnue. N’emploie pas deux formes différentes de ce mot. Tu peux le conjuguer ou l’accorder si la grammaire l’exige, mais ne le remplace pas par un synonyme.`,
            ...concreteBehaviorInstructions('fr'),
            'Respecte la grammaire française.',
            'Réponds uniquement par la phrase complète.',
        ].join('\n')
    }
    return [
        `Target word: "${target}"`,
        ...(avoidLine ? [avoidLine] : []),
        '',
        'Write one natural English sentence of 8 to 15 words.',
        `Use the exact target word "${target}" exactly once, without changing its spelling or form.`,
        ...concreteBehaviorInstructions('en'),
        'Use correct English grammar.',
        'Return only the complete sentence.',
    ].join('\n')
}

/**
 * Separate translation call made after the sentence has passed the hard gate.
 * When an English learner asks for English "translation", ask for a simpler
 * English explanation instead of repeating the sentence, matching the formal
 * site's English-practice convention. Chinese is always a translation.
 */
export function buildTranslationPrompt(
    sentence: string,
    sourceLanguage: PracticeLanguage,
    target: TranslationTarget,
): string {
    const cleanSentence = sentence.normalize('NFC').trim()
    if (target === 'zh') {
        if (sourceLanguage === 'fr') {
            return [
                'Traduis la phrase suivante en chinois simplifié naturel.',
                'Conserve tout le sens de la phrase, sans ajouter d’explication ni de commentaire.',
                'Réponds uniquement par la traduction.',
                `Phrase : ${cleanSentence}`,
            ].join('\n')
        }
        return [
            'Translate the following English sentence into natural Simplified Chinese.',
            'Keep the full meaning of the sentence. Do not add explanations or comments.',
            'Return only the translation.',
            `Sentence: ${cleanSentence}`,
        ].join('\n')
    }
    if (sourceLanguage === 'fr') {
        return [
            'Traduis la phrase suivante en anglais naturel.',
            'Conserve tout le sens de la phrase, sans ajouter d’explication ni de commentaire.',
            'Réponds uniquement par la traduction.',
            `Phrase : ${cleanSentence}`,
        ].join('\n')
    }
    return [
        'Explain the meaning of the following English sentence in simpler English.',
        'Do not repeat the original sentence. Return only the simpler English explanation.',
        `Sentence: ${cleanSentence}`,
    ].join('\n')
}
