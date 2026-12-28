import type { PracticeLanguage, Question } from "./types"
import { ui } from "./language"

type Example = [sentence: string, english: string, chinese: string]
type Card = [word: string, first: Example, review: Example]

const decks: Record<PracticeLanguage, Card[]> = {
    en: [
        ["borrow",
            ["I forgot my pen. Can I _____ yours until lunch?", "Can I use your pen and give it back at lunchtime?", "我忘带笔了。能借用你的笔到午饭时间吗？"],
            ["You can _____ three books from the library for free.", "You can take three library books home and return them later.", "你可以从图书馆免费借三本书。"]],
        ["curious",
            ["The _____ child kept asking why the sky was blue.", "The child wanted to know why the sky was blue.", "那个好奇的孩子一直问天空为什么是蓝色的。"],
            ["I was _____ about the noise, so I opened the door.", "I wanted to find out what made the noise.", "我很好奇是什么声音，于是打开了门。"]],
        ["despite",
            ["We finished the race _____ the heavy rain.", "It rained hard, but we finished the race.", "尽管下着大雨，我们还是跑完了全程。"],
            ["She fell asleep _____ the loud music next door.", "The music was loud, but she still fell asleep.", "尽管隔壁音乐声很大，她还是睡着了。"]],
        ["rarely",
            ["I _____ eat out, maybe once or twice a year.", "I almost never go to restaurants.", "我很少在外面吃饭，一年大概一两次。"],
            ["It _____ snows here. Most winters we see no snow at all.", "Snow is very unusual here.", "这里很少下雪，大多数冬天都看不到雪。"]],
        ["confidence",
            ["After weeks of practice, I finally had the _____ to sing alone.", "Practice helped me believe I could sing on my own.", "练习了几周后，我终于有信心独唱了。"],
            ["Her first win gave her the _____ to enter another race.", "Winning made her believe she could compete again.", "第一次获胜让她有信心再参加一场比赛。"]],
        ["patient",
            ["Please be _____ while the computer restarts.", "Please wait calmly for the computer to start again.", "电脑重启时请耐心等待。"],
            ["Our teacher is so _____ that she never gets angry about mistakes.", "Our teacher stays calm when we make mistakes.", "老师很有耐心，从不因为我们犯错而生气。"]],
        ["achieve",
            ["We train every day to _____ our goal of winning the cup.", "We practise daily because we want to win the cup.", "我们每天训练，争取实现夺冠的目标。"],
            ["What do you hope to _____ by the end of this year?", "What would you like to accomplish this year?", "你希望在今年年底前实现什么目标？"]],
        ["future",
            ["Nobody knows what will happen in the _____.", "We cannot know for sure what will happen later.", "没人知道未来会发生什么。"],
            ["We talked about our plans for the _____ after graduation.", "We discussed what we wanted to do after graduating.", "我们聊了毕业后对未来的打算。"]]
    ],
    fr: [
        ["soleil",
            ["Le _____ brille, alors je mets mes lunettes noires.", "The sun is shining, so I put on my sunglasses.", "阳光明媚，我戴上了墨镜。"],
            ["Le _____ se lève à six heures ce matin.", "The sun rises at six this morning.", "今天早上太阳六点升起。"]],
        ["accueillir",
            ["Je vais à la gare pour _____ mes amis.", "I’m going to the station to meet my friends.", "我要去车站迎接朋友。"],
            ["Nous préparons une fête pour _____ les nouveaux élèves.", "We’re planning a party to welcome the new students.", "我们正筹备一场迎接新同学的聚会。"]],
        ["malgré",
            ["Nous jouons dehors _____ la pluie et le vent.", "We play outside despite the wind and rain.", "尽管刮风下雨，我们还是在外面玩。"],
            ["Elle termine la course _____ une douleur au genou.", "She finishes the race despite a sore knee.", "尽管膝盖疼，她还是跑完了全程。"]],
        ["souvent",
            ["Je vais _____ à la piscine, presque tous les jours.", "I often go swimming, almost every day.", "我常去游泳池，几乎每天都去。"],
            ["Il appelle _____ sa mère, parfois trois fois par jour.", "He calls his mother often, sometimes three times a day.", "他经常给妈妈打电话，有时一天三次。"]],
        ["confiance",
            ["Je lui raconte mes secrets parce que je lui fais _____.", "I tell her my secrets because I trust her.", "我把秘密告诉她，因为我信任她。"],
            ["Chaque petite victoire me donne plus de _____ en moi.", "Each small win gives me more self-confidence.", "每一次小小的胜利都让我更自信。"]],
        ["réussir",
            ["Pour _____ cet examen, tu dois obtenir au moins dix sur vingt.", "To pass this exam, you need at least ten out of twenty.", "要通过这场考试，二十分里你至少要拿到十分。"],
            ["Il faut bien suivre la recette pour _____ ce gâteau.", "Follow the recipe carefully to make this cake successfully.", "要做好这个蛋糕，得仔细按照食谱操作。"]],
        ["avenir",
            ["Après le lycée, quel métier aimerais-tu exercer à l’_____ ?", "What job would you like to do in the future after high school?", "高中毕业后，你将来想做什么工作？"],
            ["Personne ne peut prédire l’_____ avec certitude.", "Nobody can predict the future with certainty.", "没人能准确预知未来。"]],
        ["maison",
            ["Nous habitons dans une petite _____ avec un jardin.", "We live in a small house with a garden.", "我们住在一栋带花园的小房子里。"],
            ["Après les cours, je rentre à la _____ à pied.", "After class, I walk home.", "下课后我步行回家。"]]
    ]
}

export function demoQuestions(language: PracticeLanguage, round: number): Question[] {
    return decks[language].map(([word, first, review], i) => {
        const [sentence, english, chinese] = round % 2 ? first : review
        return { id: i + 1, word, answer: word, sentence, translation: ui(english, chinese), language }
    })
}
