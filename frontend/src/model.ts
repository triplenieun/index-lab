export interface Spec {
  projection?: 'product'
  scenario: string
  size: number
  distribution: string
  operation: string
  predicate: string
  sort: string
  value: string
  repetitions: number
  indexes: string[][]
}

export interface Session {
  admin: boolean
  loginEnabled: boolean
  csrf: string
  csrfHeader: string
  guestLimit: number
  guestRemaining: number
}
export interface Probe { connected: boolean; message: string; capabilities: Record<string,boolean> }
export interface Preview { sql: string; ddl: string[]; expectation: string }
export interface Step {
  id: number
  parentId: number | null
  operation: string
  objectName?: string
  estimatedRows?: number
  actualRows?: number
  cost?: number
}
export interface Variant {
  columns: string[]
  metrics: Record<string, number | undefined>
  samples: number[]
  plan: Step[]
  planText: string | null
  insights: string[]
}
export interface Run {
  id: string
  spec: Spec
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'CANCELLED' | 'FAILED'
  progress: number
  message: string
  published: boolean
  guest: boolean
  createdAt: string
  finishedAt?: string
}
export interface Detail extends Run {
  result?: {preview: Preview; variants: Variant[]; warnings: string[]}
  cpu: {at: string; value: number}[]
  cpuStatus: string
}

export const scenarios: Record<string,string> = {
  customer:'고객별 주문 조회', selectivity:'주문 상태와 선택도', composite:'복합 인덱스의 컬럼 순서',
  covering:'커버링 인덱스', sort:'최근 주문 정렬', function:'날짜 함수와 범위 검색',
  skew:'데이터 편중과 지역별 검색', write:'인덱스 유지 비용'
}
export const predicates: Record<string,string> = {
  customer:'고객 ID 일치', status:'주문 상태 일치', customer_date:'고객 ID + 기간',
  date:'주문 날짜 범위', date_function:'날짜 함수 TRUNC', amount:'주문 금액 범위', region:'지역 일치'
}
export const choices: Record<string,string[]> = {
  customer:['42','7351'], customer_date:['42','7351'], status:['COMPLETE','CANCELLED'],
  region:['SEOUL','JEJU'],amount:['10,000 이상','99,900 이상']
}
export const sizes = [100000,1000000,10000000]
export const sizeLabel = (n:number) => n===10000000?'1천만 건':(n/10000).toLocaleString('ko-KR')+'만 건'
export const columns = ['customer_id','order_date','amount','status','product_id','region','order_id']
export const initial: Spec = {
  scenario:'customer', size:1000000, operation:'SELECT', distribution:'uniform', predicate:'customer',
  value:'common', sort:'NONE', repetitions:10, indexes:[['customer_id'],['customer_id','order_date']]
}
const presets: Record<string,Partial<Spec>> = {
  selectivity:{predicate:'status',distribution:'skewed',indexes:[['status'],['status','amount']]},
  composite:{predicate:'customer_date',indexes:[['customer_id','order_date'],['order_date','customer_id']]},
  covering:{indexes:[['customer_id'],['customer_id','amount']]},
  sort:{sort:'DESC'},
  function:{predicate:'date_function',indexes:[['order_date']]},
  skew:{distribution:'skewed',predicate:'region',indexes:[['region'],['region','amount']]},
  write:{operation:'UPDATE',indexes:[['status'],['status','amount']]}
}
export function preset(name:string, current:Spec) {
  return {...initial,...presets[name],scenario:name,size:current.size,repetitions:current.repetitions}
}

export type LabMode = 'guest' | 'preview' | 'admin'
export const guestScenarios = Object.fromEntries(Object.entries(scenarios).filter(([key])=>key!=='write'))
export function guestSpec(spec:Spec):Spec {
  const select = spec.operation==='SELECT' && spec.scenario!=='write'
  return {...(select?spec:preset('customer',spec)),size:100000,repetitions:5,operation:'SELECT'}
}
export function visibility(run:Run) {
  return run.published?'공개':run.guest?'방문자 실험':'비공개'
}

export const runTitle = (s:Spec) => {
  if(s.operation!=='SELECT')return '인덱스 유지 비용 · '+s.operation
  const v=choices[s.predicate]?.[s.value==='rare'?1:0]
  const title=s.predicate==='date'?'주문일 범위 검색':s.predicate==='date_function'?'날짜 함수 TRUNC':s.predicate==='amount'?'주문 금액 범위':scenarios[s.scenario]
  return title+(v?' · '+v:'')
}
export function covers(s:Spec,cols:string[]){
  if(s.operation!=='SELECT')return false
  const fields:Record<string,string[]>={customer:['customer_id'],customer_date:['customer_id','order_date'],status:['status'],date:['order_date'],date_function:['order_date'],amount:[],region:['region']}
  return ['amount',...fields[s.predicate],...(s.projection==='product'?['product_id']:[]),...(s.sort==='NONE'?[]:['customer_id','order_date'])].every(field=>cols.includes(field))
}
export const stamp = (t:string) => new Date(t).toLocaleString('ko-KR',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
export const isPending = (r:Run) => r.status==='QUEUED'||r.status==='RUNNING'
export const base = import.meta.env.BASE_URL
export const errorMessage = (e:unknown) => e instanceof Error ? e.message : '요청을 처리할 수 없습니다.'
export async function request<T>(path:string, session?:Session, body?:unknown, method='POST'):Promise<T> {
  const headers:Record<string,string> = {}
  if (session?.csrf) headers[session.csrfHeader]=session.csrf
  if (body !== undefined) headers['Content-Type']='application/json'
  const response=await fetch(base+path,{headers,method:session?method:'GET',body:JSON.stringify(body),cache:'no-store'})
  if (response.status===204) return undefined as T
  const data=await response.json().catch(()=>null)
  if (!response.ok || data===null) throw new Error(data?.message || 'API에 연결하지 못했습니다. 서버 상태를 확인해 주세요.')
  return data
}
