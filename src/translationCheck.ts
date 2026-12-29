import { cleanGeneratedSentence } from './sentenceCheck.ts'

export type TranslationTarget = 'zh' | 'en'

export interface TranslationCheckResult {
    /** Cleaned generated translation/explanation. */
    translation: string
    /** Mechanical language/form checks; empty when passed. */
    reasons: string[]
    passed: boolean
}

function comparable(text: string): string {
    return text.normalize('NFC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// Models occasionally echo the translation instruction instead of translating.
// Catch only explicit prompt fragments; this is not a semantic fidelity score.
const INSTRUCTION_ECHO = /(?:maintain(?:ed|s)? the meaning of the sentence|without adding any explanation or comment|return only the (?:translation|sentence|explanation)|keep (?:the )?full meaning|translate the following|explain the meaning of the following|conserve[rz]? tout le sens de la phrase|sans ajouter d[’']explication|réponds uniquement par la traduction|traduis la phrase suivante)/iu

/**
 * Lightweight mechanical checks for the test page's separate translation call.
 * It can detect an empty answer, the wrong script, and a verbatim repetition,
 * but it cannot judge fidelity or naturalness. Semantic translation quality
 * must be reviewed by a human or a dedicated evaluator.
 */
export function checkGeneratedTranslation(
    raw: string,
    sourceSentence: string,
    target: TranslationTarget,
): TranslationCheckResult {
    const translation = cleanGeneratedSentence(raw)
    const reasons: string[] = []
    if (!translation) reasons.push('traduction_vide')
    if (target === 'zh') {
        if (translation && !/\p{Script=Han}/u.test(translation)) reasons.push('langue_cible_non_chinoise')
    } else {
        if (translation && /\p{Script=Han}/u.test(translation)) reasons.push('langue_cible_non_anglaise')
        if (translation && !/\p{L}/u.test(translation)) reasons.push('langue_cible_non_anglaise')
    }
    if (translation && comparable(translation) === comparable(sourceSentence)) {
        reasons.push('traduction_identique_a_la_phrase')
    }
    if (translation && INSTRUCTION_ECHO.test(translation)) reasons.push('texte_d_instruction_dans_la_traduction')
    return { translation, reasons, passed: reasons.length === 0 }
}
