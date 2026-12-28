const preview = import.meta.env.DEV ? new URLSearchParams(location.search).get("ui") : null
export const chinese = preview === "zh" || (preview !== "en" && /^zh(?:-|$)/i.test(navigator.language))
document.documentElement.lang = chinese ? "zh-CN" : "en"

export function ui(english: string, chineseText: string): string {
    return chinese ? chineseText : english
}
