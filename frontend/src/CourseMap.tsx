import {ArrowRight, Check, ChevronRight, Database, GitBranch, Layers, ScanLine, Search, Route, SlidersHorizontal, ArrowDownUp, CalendarDays, ChartColumn, PencilLine, Waypoints, BookOpen, CircleCheck} from 'lucide-react'
import {lessons} from './lessons'
import {ListFilter, FileSearch, ListTree, MemoryStick, Gauge, Grid3x3, ChartNoAxesCombined, Trophy} from 'lucide-react'

export const lessonNumber=(i:number)=>String(i+1).padStart(2,'0')
const icons=[ListFilter,Database,ScanLine,FileSearch,ListTree,GitBranch,Route,MemoryStick,Gauge,Search,Grid3x3,Layers,Waypoints,ArrowDownUp,CalendarDays,ChartColumn,ChartNoAxesCombined,SlidersHorizontal,PencilLine,Trophy]
const sections=['데이터를 찾는 과정','탐색과 성능 측정','인덱스 설계','실무 판단과 종합 실습']

function IndexIllustration(){
  const boxes=[[53,158],[143,158],[233,158],[323,158]]
  return <svg className="course-art" viewBox="0 0 456 216" aria-hidden="true">
    <defs>
      <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#9a8ee0" opacity=".4"/></pattern>
      <linearGradient id="branchFill" x2="1" y2="1"><stop stopColor="#826dfc"/><stop offset="1" stopColor="#4930c7"/></linearGradient>
    </defs>
    <rect width="456" height="216" fill="url(#dots)" rx="32"/>
    <g stroke="#b3b0e4" strokeWidth="2" fill="none">
      <path d="M224 47V66H314V88M134 114V136H89V158M314 114V136H269V158M314 136H359V158"/>
      <path stroke="#6049e9" strokeWidth="3" d="M224 47V66H134V88M134 114V136H179V158"/>
    </g>
    {[[224,30,50],[134,99,32],[314,99,74]].map(([x,y,v],i)=><g key={v}>
      <rect x={x-34} y={y-16} width="68" height="34" rx="9" fill={i===2?'white':'url(#branchFill)'} stroke={i===2?'#cac7e3':'#6753d9'}/>
      <text x={x} y={y+6} fill={i===2?'#736996':'white'}>{v}</text>
    </g>)}
    {boxes.map(([x,y],i)=><g key={i}>
      <rect x={x} y={y} width="72" height="34" rx="8" fill="white" stroke={i===1?'#6244e0':'#cac7e3'}/>
      {i===1&&<rect x={x+36} y={y+1} width="35" height="32" rx="7" fill="#5137d9"/>}
      <text x={x+18} y={y+22} fill="#5b527f">{[12,32,50,74][i]}</text>
      <text x={x+54} y={y+22} fill={i===1?'white':'#5b527f'}>{[28,42,69,87][i]}</text>
    </g>)}
    <g transform="translate(20 25)"><rect width="116" height="28" rx="14" fill="#fff" stroke="#d4cef7"/><text x="58" y="19" fill="#5238d6" fontSize="12">고객 번호 42</text></g>
    <circle cx="179" cy="136" r="5" fill="#6146e8" stroke="white" strokeWidth="2"/>
  </svg>
}

export function CourseMap({done}:{done:number[]}){
  const next=lessons.findIndex((_,i)=>!done.includes(i))
  return <div className="course">
    <section className="course-hero">
      <div>
        <div className="course-label"><BookOpen/> 인덱스 학습 과정 · 4개 단원</div>
        <h1>인덱스는 왜 빠를까요?</h1>
        <p>주문 한 건을 찾는 과정부터 시작해요. 그림으로 원리를 익히고<br className="wide-only"/> 실제 Oracle에서 내 예상과 결과를 비교해 보세요.</p>
        <div className="course-cta">
          <a className="primary" href={'#/learn/'+lessons[Math.max(0,next)].slug}>{next<0?'처음부터 복습하기':done.length?'이어서 학습하기':'첫 수업 시작하기'} <ArrowRight/></a>
          <a className="text-action" href="#/learn/mission"><Trophy/>종합 실습</a>
          <a className="text-action" href="#/lab">자유 실험으로 이동 <ChevronRight/></a>
        </div>
      </div>
      <IndexIllustration/>
    </section>
    <div className="course-bar">
      <h2>학습 과정</h2>
      <div><progress aria-label="퀴즈 완료 수" max={lessons.length} value={done.length}/><b>{done.length} / {lessons.length}</b> 완료</div>
    </div>
    <div className="course-groups">
      {sections.map((section,g)=><section key={section} className={'panel course-group part-'+g}>
        <h3><span>{g+1}</span>{section}</h3>
        {lessons.slice(5*g,5*g+5).map((item,j)=>{
          const i=g*5+j,Icon=icons[i]
          const complete=done.includes(i)
          return <a key={i} className={'course-link'+(next===i?' next':'')+(complete?' done':'')} href={'#/learn/'+item.slug}>
            <span className="course-icon">{complete?<CircleCheck/>:<Icon/>}</span>
            <span><small>{lessonNumber(i)} {complete?'· 완료':''}</small><strong>{item.title}</strong></span>
            <ChevronRight/>
          </a>
        })}
      </section>)}
    </div>
    <p className="muted course-tip"><Check/>확인 퀴즈를 맞히면 이 브라우저에 진도가 저장돼요. 어떤 수업부터 시작해도 좋습니다.</p>
  </div>
}
