import {registerHooks} from 'node:module'
import fs from 'node:fs'
import assert from 'node:assert/strict'
globalThis.location={search:"?ui=zh"}
globalThis.document={baseURI:"http://localhost/beyond-correct/",documentElement:{}}
// Resolve Vite-style imports under Node. Only the language and network
// adapters are replaced. A model import or off-site fetch fails this test.
let forbidden=0
registerHooks({
 resolve(spec,ctx,next){
 if(spec.includes('transformers')){forbidden++;throw Error(spec)}
 if(spec.startsWith('.')&&!spec.endsWith('.ts'))spec+='.ts'
 return next(spec,ctx)
 },
 load(url,ctx,next){if(url.endsWith('/language.ts'))return {format:'module',shortCircuit:true,source:"export const chinese=true;export const ui=(en,zh)=>zh"};return next(url,ctx)}
})
globalThis.fetch=async input=>{
 const u=new URL(input);if(!u.href.startsWith(document.baseURI)){forbidden++;throw Error(input)}
 return new Response(fs.readFileSync('public/'+u.pathname.slice('/beyond-correct/'.length)))
}
const {generateBatch}=await import('../src/quiz.ts')
const {gradeQuiz}=await import('../src/grading.ts')
const {updateSession,createSession}=await import('../src/session.ts')
let opts={poolOnly:true,definitions:{bear:'忍受'}}
let generate=words=>generateBatch(words,()=>{},undefined,'en',opts)
let qs=await generate(['bear','achieve','curious','borrow','patient','confidence','rarely','zzz-no-such-word'])

assert(qs.length>=3 && qs.every(q=>q.exampleId&&q.word!=='bear'))
let submit=(q,again)=>gradeQuiz(q,q.map((x,i)=>({questionId:x.id,answer:i===0&&!again?'wrong':x.answer,guessed:i===1&&!again})))
let state=updateSession(createSession(qs.length),qs,submit(qs,false))
assert.equal(state.reviewWords.size,2)
let review=await generate([...state.reviewWords])
assert.equal(review.length,2)
state=updateSession(state,review,submit(review,true))
assert.equal(state.masteredWords.size,qs.length)
assert.equal(state.reviewWords.size,0)
assert.equal((await generate(['bear','zzz-no-such-word'])).length,0)
const { loadExamList } = await import('../src/examLists.ts')
const { parseVocabularyInput,formatVocabularyEntries,buildDefinitionMap,vocabularyKey } = await import('../src/vocabulary.ts')
let total=0
for (const bank of ['gaokao','cet4','cet6','kaoyan']) {
    const rows=await loadExamList(bank)
    const examDefinitions=new Map(rows.map(e=>[vocabularyKey(e.word),e.definition]))
    const parsed=parseVocabularyInput(formatVocabularyEntries(rows),'en')
    let seed=123
    for(let i=parsed.length-1;i>0;i--){
        const j=(seed=seed*16807%2147483647)%(i+1)
        ;[parsed[i],parsed[j]]=[parsed[j],parsed[i]]
    }
    opts={poolOnly:true,definitions:buildDefinitionMap(parsed),examDefinitions,
        parts:new Map(parsed.map(e=>[vocabularyKey(e.word),e.partOfSpeech]))}
    let count=0
    for(let i=0;i<80;i+=8){
        const batch=await generate(parsed.slice(i,i+8).map(e=>e.word))
        for (const q of batch) {
            assert.ok(q.exampleId)
            assert.equal(q.definition,examDefinitions.get(vocabularyKey(q.word)))
        }
        count+=batch.length
    }
    console.log(bank,count+'/80')
    assert.ok(count>=75,bank)
    total+=count
}
assert.equal(total,319)
assert.equal(forbidden,0)
console.log('PASS pure, mixed, empty, wrong, guess, review, no API/model')
