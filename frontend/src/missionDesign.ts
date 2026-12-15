import type {Spec} from './model'

export const goals={speed:'응답 시간',reads:'논리적 읽기',sort:'정렬 생략',space:'저장 공간'}
export type Goal=keyof typeof goals
export type Submission={id:string;reused?:boolean}
export type Draft={
  indexes:string[][]
  pick:number
  aim:Goal
  reason:string
  review:string
  chosen?:number
  read?:Submission
  write?:Submission
}
export const blank=():Draft=>({indexes:[['customer_id'],['order_date']],pick:1,aim:'reads',reason:'',review:''})
export function editDesign(d:Draft,indexes:string[][]):Draft{
  return {...d,indexes,pick:Math.min(d.pick,indexes.length),reason:'',review:'',chosen:undefined,read:undefined,write:undefined}
}
export function missionSpec(template:Spec,admin:boolean,indexes:string[][],write=false):Spec{
  if(write&&!admin)throw Error('쓰기 실험은 관리자만 실행할 수 있어요.')
  return {...template,scenario:write?'write':'sort',size:admin?1000000:100000,repetitions:admin?10:5,
    distribution:'skewed',predicate:'customer',value:'common',operation:write?'INSERT':'SELECT',
    sort:write?'NONE':'DESC',indexes}
}
export function sameConditions(a:Spec,b:Spec){
  return a.operation===b.operation&&a.size===b.size&&a.repetitions===b.repetitions&&
    a.distribution===b.distribution&&a.predicate===b.predicate&&a.value===b.value&&
    a.sort===b.sort&&a.projection===b.projection&&JSON.stringify(a.indexes)===JSON.stringify(b.indexes)
}
export function designError(cols:string[][]){
  if(!cols.length)return '비교할 보조 인덱스를 한 개 이상 추가해 주세요.'
  if(cols.some(c=>c.length===1&&c[0]==='order_id'))return '주문 번호에는 기본키 인덱스가 있어요. 다른 컬럼을 선택해 보세요.'
  if(new Set(cols.map(c=>c.join())).size!==cols.length)return '두 인덱스가 같아요. 컬럼이나 순서를 바꿔 주세요.'
  return ''
}
export function designAdvice(keys:string[]){
  if(!keys.length)return '기준은 보조 인덱스를 유지할 공간이 들지 않아요. 고객과 날짜순으로 바로 찾을 경로가 없는 비용을 살펴보세요.'
  const text:string[]=[]
  if(keys[0]==='customer_id'){
    text.push('첫 키가 고객 번호라서 42번 고객의 주문을 한 구간에서 찾을 수 있어요.')
    text.push(keys[1]==='order_date'?'그 안에서 주문 날짜를 역순으로 읽으면 최신 100건에서 멈출 수 있어요.':
      '고객 번호 다음에 주문 날짜가 없어서 최신순을 얻기 위한 정렬이 필요할 수 있어요.')
  }else if(keys[0]==='order_date'){
    text.push('최신 날짜부터 읽을 수 있지만 다른 고객의 주문도 섞여 있어요. 42번 고객의 100건을 모으기까지 몇 건을 확인할지는 분포에 따라 달라져요.')
  }else text.push('첫 컬럼에 검색 조건이 없어요. 고객 번호가 같은 주문만 골라 읽을 수 있을지 살펴보세요.')
  text.push(['customer_id','order_date','amount'].every(c=>keys.includes(c))?
    '화면에 필요한 세 컬럼이 모두 있어요. 인덱스만 읽는 경로와 키가 커지는 비용을 함께 확인하세요.':
    '이 인덱스만으로는 조회할 모든 값을 얻을 수 없어요. 원본 행에 접근하는 단계를 확인하세요.')
  return text.join(' ')
}
const storage=(admin:boolean)=>'index-lab.mission.v1.'+(admin?'admin':'guest')
export function restoreMission(admin:boolean,columns:string[]):Draft{
  try{
    const data=JSON.parse(sessionStorage.getItem(storage(admin))||'null')
    if(data&&Array.isArray(data.indexes)&&data.indexes.length<=2&&data.indexes.every((arr:unknown)=>
        Array.isArray(arr)&&arr.length>0&&arr.length<=4&&arr.every(c=>columns.includes(c))&&new Set(arr).size===arr.length)&&
      Object.hasOwn(goals,data.aim)&&Number.isInteger(data.pick)&&data.pick>=0&&data.pick<=data.indexes.length&&
      typeof data.reason==='string'&&typeof data.review==='string'&&[data.read,data.write].every(x=>!x||/^[a-f0-9-]{36}$/.test(x.id))&&
      (!data.write||admin&&data.read))return data
  }catch{/* A blocked browser can still run the lab. */}
  return blank()
}
export function saveMission(draft:Draft,admin:boolean){
  try{sessionStorage.setItem(storage(admin),JSON.stringify(draft));return true}
  catch{return false}
}
