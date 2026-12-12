export const metrics:Record<string,[string,string,string]>={
  wallMs:['실행 시간','ms','JDBC가 요청을 보내고 결과를 모두 받기까지의 평균입니다. 쓰기는 1,000건 기준이며 롤백 시간을 제외합니다.'],
  cpuMs:['CPU 시간','ms','Oracle이 해당 SQL 실행에 쓴 평균 CPU 시간입니다. 대기 시간과 DB 전체 사용률은 포함하지 않습니다.'],
  bufferGets:['논리적 읽기','블록','실행당 버퍼에서 요청한 블록 수입니다. 같은 결과를 더 적은 블록으로 얻었는지 확인하세요.'],
  indexBytes:['인덱스 크기','MiB','추가한 인덱스에 할당된 세그먼트 크기입니다. 기본키 공간은 제외합니다.'],
  dbMs:['DB 경과 시간','ms','파싱, 실행, 결과 인출에 걸린 DB 내부 누적 시간의 실행당 평균입니다.'],
  medianMs:['중앙값','ms','반복 시간을 정렬한 가운데 값입니다. 일부 느린 실행의 영향을 덜 받습니다.'],
  p95Ms:['P95','ms','측정값의 95%가 이 시간 안에 끝났습니다. 표본이 작으면 최댓값과 같을 수 있어요.'],
  diskReads:['디스크 읽기','회','실행당 물리적으로 읽은 횟수입니다. 이전 실행으로 캐시가 채워지면 줄어들 수 있습니다.'],
  readBytes:['물리적 읽기','KiB','스토리지에서 실제로 읽은 데이터의 실행당 평균 크기입니다.'],
  rows:['일치·처리 건수','건','집계 전 조건에 맞는 행 수, 정렬 조회의 반환 행 수 또는 쓰기로 바뀐 행 수입니다.'],
  selectivity:['선택도','%','전체 주문에서 조건에 맞는 행의 비율입니다. 작을수록 인덱스 탐색에 유리할 수 있어요.'],
  cost:['예상 비용','', '옵티마이저가 계산한 상대적 비용입니다. 시간 단위가 없으며 같은 SQL의 대안끼리 비교합니다.'],
  planHash:['계획 해시','', '실제 커서의 실행 계획 식별값입니다. 서로 다른 값은 계획 구조의 변경을 의미합니다.'],
  blevel:['BLEVEL','단계','루트에서 리프까지 내려가는 브랜치 단계 수입니다. 0이면 루트가 리프 역할도 합니다.'],
  leafBlocks:['리프 블록','블록','인덱스 키를 보관하는 리프 블록 수입니다. 범위 스캔 비용과 관련이 있습니다.'],
  clusteringFactor:['클러스터링 팩터','','인덱스 순서로 읽을 때 테이블 블록이 바뀌는 정도입니다. 행 수에 가까울수록 데이터가 흩어져 있습니다.'],
  distinctKeys:['고유 키','개','인덱스 컬럼 조합의 고유값 개수에 대한 Oracle 통계입니다. 표본 추정으로 실제와 다를 수 있습니다.'],
  createMs:['인덱스 생성 시간','ms','인덱스 생성문이 완료될 때까지의 시간입니다. 별도의 통계 수집 시간은 제외합니다.'],
  redoBytes:['리두 로그','KiB','1,000건을 변경할 때 세션에서 생성한 평균 복구 로그 크기입니다. 롤백 전에 수집합니다.']
}
export const groups:Record<string,string[]>={
  '실행 성능':['wallMs','dbMs','cpuMs','medianMs','p95Ms','rows','selectivity'],
  '읽기 비용':['bufferGets','diskReads','readBytes'],
  '실행 계획':['cost','planHash'],
  '인덱스 구조':['indexBytes','blevel','leafBlocks','clusteringFactor','distinctKeys'],
  '유지 비용':['createMs','wallMs','redoBytes']
}
export const number=(n?:number|null,digits=3)=>n==null?'측정 불가':n.toLocaleString('ko-KR',{maximumFractionDigits:digits})
export function value(k:string,n?:number){
  return n==null?undefined:n/(k==='indexBytes'?1048576:k==='readBytes'||k==='redoBytes'?1024:1)
}
export function format(k:string,n?:number){
  if(n==null)return '측정 불가'
  if(k==='planHash')return String(n)
  const [,unit]=metrics[k]
  return number(n,k==='selectivity'||Math.abs(n)<0.01?6:3)+(unit?' '+unit:'')
}
export function delta(k:string,reference?:number,n?:number){
  if(n==null||reference==null||k==='planHash')return ''
  if(n===reference)return '변화 없음'
  if(!reference)return '+'+format(k,n)
  return (n<reference?'↓ ':'↑ ')+number(Math.abs(n/reference-1)*100,1)+'%'
}
export const variantLabel=(i:number)=>['기준','인덱스 A','인덱스 B'][i]
