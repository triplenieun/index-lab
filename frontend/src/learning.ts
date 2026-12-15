import type {Spec} from './model'

export type FollowUp = {from:string; target:Spec; label:string}
export type Prediction = {lesson?:number; pick:string; prompt:string; hint?:string; fastest?:number}
export type Attempt = {id:string; reused:boolean; pick:number}
export const progressKey='index-lab.learn.completed.v2'
export const legacyTopics=['blocks','full','btree','rowid','selectivity','composite','covering','sort','function','skew','write','optimizer']
const key=(name:string)=>'index-lab.learn.v2.'+name
export function completed(topics:string[],read:(key:string)=>string|null){
  const parse=(k:string):unknown[]=>{
    try{const data=JSON.parse(read(k)||'[]');return Array.isArray(data)?data:[]}
    catch{return []}
  }
  const done=new Set(parse(progressKey))
  for(const old of parse('index-lab.learn.completed.v1')){
    if(typeof old==='number'&&Number.isInteger(old)&&legacyTopics[old])done.add(legacyTopics[old])
  }
  return topics.flatMap((slug,i)=>done.has(slug)?[i]:[])
}
// A blocked Storage API must not prevent an experiment.
const memory = new Map<string,unknown>()
function stored<T>(name:string):T|undefined{
  if(memory.has(name))return memory.get(name) as T|undefined
  try{return JSON.parse(sessionStorage.getItem(key(name))||'null')??undefined}
  catch{return undefined}
}
function save(name:string,data:unknown){
  memory.set(name,data)
  try{sessionStorage.setItem(key(name),JSON.stringify(data))}catch{/* temporary tab state */}
}
export function savePrediction(id:string,prediction?:Prediction){
  save('prediction.'+id,prediction??null)
  if(prediction?.lesson!=null)save('prediction.'+id+'.'+prediction.lesson,prediction)
}
export function predictionFor(id:string,lesson?:number){
  const p=stored<Prediction>('prediction.'+id+(lesson==null?'':'.'+lesson))
  if(p&&typeof p.pick==='string'&&typeof p.prompt==='string'&&(!p.hint||typeof p.hint==='string'))return p
}
export function lessonReference(index:number,focus:number){
  return focus>1&&[11,12,13,17].includes(index)?1:0
}
export function attemptFor(lesson:number){
  const a=stored<Attempt>('lesson.'+lesson)
  return a&&/^[a-f0-9-]{36}$/.test(a.id)&&Number.isInteger(a.pick)?a:undefined
}
export function rememberAttempt(lesson:number,attempt?:Attempt){
  save('lesson.'+lesson,attempt??null)
}
export function followUps(s:Spec){
  const list:{label:string;target:Spec;watch:string}[]=[]
  const change=(label:string,patch:Partial<Spec>,watch:string)=>list.push({label,target:{...s,...patch},watch})
  if(s.operation!=='SELECT'){
    const op=s.operation==='INSERT'?'UPDATE':'INSERT'
    change(op+'로 바꾸기',{operation:op},'1,000건씩 수정할 때와 삽입할 때의 처리 시간과 리두 로그를 비교해 보세요.')
  }else{
    if(['customer','customer_date','status','region','amount'].includes(s.predicate)){
      const rare=s.value==='rare'
      change('조건값만 바꾸기',{value:rare?'common':'rare'},'같은 SQL 구조에서 일치하는 행 수와 Oracle이 선택한 경로가 달라지는지 살펴보세요.')
    }
    if(s.predicate==='date'||s.predicate==='date_function'){
      const usesFn=s.predicate==='date_function'
      change(usesFn?'TRUNC를 날짜 범위로 바꾸기':'날짜에 TRUNC 적용하기',{predicate:usesFn?'date':'date_function'},'같은 하루를 조회하는 두 조건에서 인덱스 접근과 논리적 읽기를 비교하세요.')
    }
    if(s.predicate!=='date'&&s.predicate!=='date_function'&&s.predicate!=='amount'){
      const uniform=s.distribution==='uniform'
      change((uniform?'편중':'균등')+' 분포로 바꾸기',{distribution:uniform?'skewed':'uniform'},'주문 수는 유지하고 데이터 분포가 일치율과 실행 계획에 미치는 영향을 확인하세요.')
    }
  }
  const i=s.indexes.findIndex(cols=>cols.length>1)
  if(i>=0){
    const indexes=s.indexes.map((c,j)=>i===j?[...c].reverse():c)
    if(new Set(indexes.map(c=>c.join())).size===indexes.length)
      change('인덱스 '+(i?'B':'A')+' 순서 뒤집기',{indexes},'같은 컬럼을 역순으로 배치한 뒤 인덱스에서 읽는 범위가 달라지는지 살펴보세요.')
  }
  if(s.operation==='SELECT'&&s.indexes.some(c=>!c.includes('amount')&&c.length<4)){
    const index=s.indexes.findIndex(c=>!c.includes('amount')&&c.length<4)
    const indexes=s.indexes.map((c,i)=>i===index?[...c,'amount']:c)
    if(new Set(indexes.map(c=>c.join())).size===indexes.length)
      change('인덱스 '+(index?'B':'A')+'에 금액 추가',{indexes},'테이블을 다시 읽는 단계, 논리적 읽기, 추가 저장 공간을 확인하세요.')
  }
  if(!s.indexes.length){
    const col=({status:'status',amount:'amount',region:'region',date:'order_date',date_function:'order_date'} as Record<string,string>)[s.predicate]||'customer_id'
    change(col+' 인덱스 추가',{indexes:[[col]]},'같은 작업을 인덱스가 있을 때와 없을 때 비교하세요.')
  }
  return list
}
