export const chinese = /^zh(?:-|$)/i.test(navigator.language)
document.documentElement.lang = chinese ? "zh-CN" : "en"

export function ui(english: string, chineseText: string): string {
    return chinese ? chineseText : english
}
