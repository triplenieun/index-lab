import {useState, type ReactNode} from 'react'
import {ChartColumn, ChevronLeft, ChevronRight, Database, GitBranch, Layers3, MemoryStick} from 'lucide-react'
import './concept-demo.css'

function Diagram({title, intro, icon, children}:{title:string; intro:string; icon:ReactNode; children:ReactNode}) {
  return <section className="panel concept-demo" aria-label={title}>
    <div className="cd-heading"><h2>{icon}{title}</h2><small>학습용 예시</small></div>
    <p className="cd-intro">{intro}</p>
    {children}
  </section>
}

function StepControl({step, last, change, next, start=0}:{step:number; last:number; change:(n:number)=>void; next:string; start?:number}) {
  return <div className="cd-step-control">
    <button type="button" className="outline" disabled={step===0} onClick={()=>change(step-1)}><ChevronLeft/>이전</button>
    <span>{step+start} / {last+start}</span>
    <button type="button" className="outline" disabled={step===last} onClick={()=>change(step+1)}>{next}<ChevronRight/></button>
  </div>
}

function Metric({label, value}:{label:string; value:string}) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>
}

const planSteps = [
  {id:3, name:'INDEX RANGE SCAN', count:9, detail:'고객 42의 키 구간을 읽어 주문 행 주소 9개를 테이블 접근 연산에 넘겨요.'},
  {id:2, name:'TABLE ACCESS BY INDEX ROWID', count:9, detail:'주소로 주문 9건을 찾아 각 금액을 집계 연산에 넘겨요.'},
  {id:1, name:'SORT AGGREGATE', count:1, detail:'받은 주문 9건을 세고 금액을 더해 결과 한 행을 만들어요. SORT AGGREGATE는 이 쿼리의 집계 연산 이름이에요.'},
  {id:0, name:'SELECT STATEMENT', count:1, detail:'주문 수 9와 금액 합계가 든 한 행을 클라이언트에 반환해요.'}
]
function PlanDemo() {
  const [step,setStep] = useState(0)
  const current = planSteps[step]
  return <Diagram title="실행 계획에서 한 행 따라가기" icon={<GitBranch/>}
    intro="고객 42의 주문 9건을 합산하는 단순화한 계획이에요. 아래쪽의 인덱스에서 시작해 부모 연산으로 올라가 보세요.">
    <div className="cd-plan" aria-label="예시 계획 트리">
      {[...planSteps].reverse().map(node=><button type="button" key={node.id} aria-pressed={node.id===current.id}
        onClick={()=>setStep(planSteps.indexOf(node))} style={{marginInlineStart:`min(${node.id*4}%, ${node.id*20}px)`}}>
        <span className="cd-plan-id">{node.id}</span><code>{node.name}</code><span>{node.count}행 출력</span>
      </button>)}
    </div>
    <p className="cd-note" aria-live="polite">{current.detail}</p>
    <StepControl step={step} last={planSteps.length-1} change={setStep} next="부모 연산" start={1}/>
  </Diagram>
}

const requests = ['B2','B2','B4','B2']
function CacheDemo() {
  const [step,setStep] = useState(0)
  const completed = requests.slice(0,step)
  const cached = [...new Set(completed)]
  const latest = completed.at(-1)
  const hit = latest !== undefined && completed.slice(0,-1).includes(latest)
  return <Diagram title="같은 블록을 다시 요청하기" icon={<MemoryStick/>}
    intro="비어 있는 캐시에 두 블록이 들어갈 자리가 있어요. 이 예시에서는 다른 작업이나 블록 교체 없이 네 번 요청해요.">
    <div className="cd-board">
      <div className="cd-label">요청 순서</div>
      <ol className="cd-sequence">{requests.map((block,i)=><li key={i} data-state={i===step-1?'current':i<step?'past':''}>
        <small>{i+1}번째</small><b>{block}</b>
      </li>)}</ol>
      <div className="cd-label">버퍼 캐시</div>
      <div className="cd-cache">{[0,1].map(i=><div key={i} data-filled={!!cached[i]}>
        <Database/>{cached[i]||'빈칸'}
      </div>)}</div>
    </div>
    <dl className="cd-values"><Metric label="논리적 읽기" value={step+'회'}/><Metric label="물리적 읽기" value={cached.length+'회'}/></dl>
    <p className="cd-note" aria-live="polite">{!latest?'첫 요청부터 진행하세요.':
      hit?`${latest}를 캐시에서 다시 읽었어요. 논리적 읽기만 한 번 늘었어요.`:
      `${latest}가 캐시에 없어 저장장치에서 한 블록을 가져왔어요. 두 읽기가 각각 한 번 늘었어요.`}</p>
    <StepControl step={step} last={requests.length} change={setStep} next="다음 블록 요청"/>
  </Diagram>
}

function MetricsDemo() {
  const [last,setLast] = useState(10)
  const times = [8,9,9,10,last]
  const mean = (times.reduce((sum,n)=>sum+n,0)/times.length).toLocaleString('ko-KR',{maximumFractionDigits:1})
  return <Diagram title="다섯 번째 응답을 늦춰 보기" icon={<ChartColumn/>}
    intro="같은 SQL이 매회 블록을 12번 요청한다고 가정해요. 마지막 실행에서 기다리는 시간만 늘려 요약값이 어떻게 달라지는지 보세요.">
    <div className="cd-board">
      <ul className="cd-bars">{times.map((ms,i)=><li key={i} data-active={i===4}>
        <span>{i+1}회차</span><div><i style={{width:ms/60*100+'%'}}/></div><b>{ms} ms</b></li>)}</ul>
      <label className="cd-slider"><span>5회차 응답 시간 <b>{last} ms</b></span>
        <input type="range" min={10} max={60} step={1} value={last} aria-valuetext={last+'밀리초'} onChange={e=>setLast(Number(e.target.value))}/>
      </label>
    </div>
    <dl className="cd-values"><Metric label="평균" value={mean+' ms'}/><Metric label="중앙값" value="9 ms"/>
      <Metric label="P95" value={last+' ms'}/><Metric label="실행당 논리적 읽기" value="12회"/></dl>
    <p className="cd-note" aria-live="polite">정렬한 다섯 값의 가운데는 9 ms예요. 이 실습의 P95는 다섯 번째 값인 {last} ms예요.</p>
  </Diagram>
}

const clustered = [[1,2,3],[4,5,6],[0,0,0],[0,0,0],[0,0,0],[0,0,0]]
const scattered = [[1,0,0],[2,0,0],[3,0,0],[4,0,0],[5,0,0],[6,0,0]]
function Layout({title, blocks, step}:{title:string; blocks:number[][]; step:number}) {
  const visited = blocks.filter(rows=>rows.some(order=>order>0&&order<=step)).length
  return <div className="cd-layout">
    <h3>{title}</h3>
    <div className="cd-blocks">{blocks.map((rows,i)=><div key={i} className={step>0&&rows.includes(step)?'cd-block-current':''}>
      <b>B{i+1}</b>
      {rows.map((order,j)=><span key={j} data-hit={order>0&&order<=step} aria-label={order?'대상 주문 '+order:'다른 고객 주문'}>
        {order||'·'}</span>)}
    </div>)}</div>
    <p>방문한 서로 다른 블록 <strong>{visited}개</strong></p>
  </div>
}
function ClusteringDemo() {
  const [step,setStep] = useState(0)
  return <Diagram title="같은 주문, 두 가지 행 배치" icon={<Layers3/>}
    intro="인덱스가 가리키는 고객 주문 1~6을 같은 순서로 찾아요. 숫자는 대상 주문, 점은 다른 고객의 주문이에요.">
    <div className="cd-layouts"><Layout title="함께 모인 행" blocks={clustered} step={step}/>
      <Layout title="블록마다 흩어진 행" blocks={scattered} step={step}/></div>
    <p className="cd-note" aria-live="polite">{step===0?'첫 주문의 ROWID를 따라가 보세요.':
      `주문 ${step}의 테이블 블록은 왼쪽 B${Math.ceil(step/3)}, 오른쪽 B${step}예요. `+
      (step===6?'같은 여섯 행을 찾는 동안 방문한 블록은 각각 2개와 6개예요.':'같은 주문을 찾아도 블록을 바꾸는 시점이 다를 수 있어요.')}</p>
    <StepControl step={step} last={6} change={setStep} next="다음 ROWID"/>
  </Diagram>
}

function StatisticsDemo() {
  const [sampled,showSample] = useState(false)
  const actual = 100
  const estimate = sampled?200:3333
  return <Diagram title="지역 필터의 행 수 추정" icon={<ChartColumn/>}
    intro="서울·부산·제주 주문이 총 1만 건이고 실제 제주 주문은 100건인 예시예요. 같은 조건에서 추정에 사용할 정보만 바꿔 보세요.">
    <div className="cd-switch" role="group" aria-label="추정에 사용할 정보">
      <button type="button" aria-pressed={!sampled} onClick={()=>showSample(false)}>지역 개수만 사용</button>
      <button type="button" aria-pressed={sampled} onClick={()=>showSample(true)}>값별 빈도 사용</button>
    </div>
    <div className="cd-board">
      <div className="cd-label">지역 조건 <code>region = 'JEJU'</code></div>
      <p>{sampled?'표본 주문 100건 중 2건이 제주라면 전체에서도 2%가 제주일 것으로 추정해요.':
        '세 지역의 주문 수가 같다고 가정하면 전체의 약 3분의 1이 제주일 것으로 추정해요.'}</p>
      <div className="cd-formula">{sampled?'10,000 × (2 ÷ 100) = 200':'10,000 ÷ 3 ≈ 3,333'}</div>
      <dl className="cd-values"><Metric label="예상 행 수" value={estimate.toLocaleString('ko-KR')+'행'}/>
        <Metric label="실제 행 수" value={actual+'행'}/></dl>
    </div>
    <p className="cd-note" aria-live="polite">예상과 실제의 차이는 {(estimate-actual).toLocaleString('ko-KR')}행이에요. {sampled?
      '표본에 드문 값이 얼마나 들어갔는지에 따라 값별 빈도를 써도 오차가 남아요.':'지역 수만 알면 특정 값에 주문이 몰려 있는지 알기 어려워요.'}</p>
  </Diagram>
}

export function ConceptDemo({slug}:{slug:string}) {
  switch (slug) {
    case 'plan': return <PlanDemo/>
    case 'cache': return <CacheDemo/>
    case 'metrics': return <MetricsDemo/>
    case 'clustering': return <ClusteringDemo/>
    case 'statistics': return <StatisticsDemo/>
    default: return null
  }
}
